import {
  messagesOf,
  type Breadcrumb,
  type Client,
  type ProbaraEvent,
  type ReplayEvent,
} from '@probara/error-core';
import { redactString } from '@probara/vis-capture';
import { listenToPage } from '../page-listeners.js';
import { loadReplayModule } from '../replay-loader.js';
import { attempt } from '../tracing/timing.js';
import { isHydrationError, isOfTheApp } from './breadcrumbs.js';
import { createReplayBuffer, type ReplayBuffer } from './buffer.js';
import { canvasSamplerOf } from './canvas-sampler.js';
import { createCompressor, plainBytes, type Compressor } from './compression.js';
import { replaySettings, type ReplayOptions, type ReplayRecordingEvent } from './options.js';
import { createPageRecorder, type PageRecorder } from './recorder.js';
import {
  isExpired,
  newSession,
  storeSession,
  storedSession,
  type ReplaySampled,
  type ReplaySession,
} from './session.js';
import { memorySpan, type ReplaySpan } from './spans.js';

const CUSTOM = 5;
const META = 4;
const CHECK_EVERY_MS = 1000;
const IDLE_AFTER_MS = 300_000;
const CHECKOUT_EVERY_MS = 60_000;
const MAX_LINKS = 100;
const MAX_SEGMENT_ID = 65_535;
const MAX_CUSTOM_EVENTS = 300;
const CUSTOM_EVENTS_WINDOW_MS = 5000;
const MAX_UNSENT_IN_A_ROW = 3;
const MAX_LEAVING_BYTES = 50_000;

export type ReplayRecordingMode = 'session' | 'buffer';

interface Recording {
  readonly session: ReplaySession;
  readonly buffer: ReplayBuffer;
  mode: ReplayRecordingMode;
  playable: boolean;
  asked: boolean;
  paused: boolean;
  checkedOut: number;
  unsent: number;
  readonly awaited: Set<string>;
  readonly errors: Set<string>;
  readonly traces: Set<string>;
  readonly names: Set<string>;
  readonly urls: string[];
}

export interface Replay {
  start(sampled: ReplayRecordingMode): void;
  stop(flush: boolean | undefined): Promise<void>;
  flush(continues: boolean): Promise<void>;
  id(): string | undefined;
  mode(): ReplayRecordingMode | undefined;
  processEvent(event: ProbaraEvent): ProbaraEvent;
}

function remember(values: Set<string>, value: string): void {
  values.add(value);
  const [oldest] = values;
  if (values.size > MAX_LINKS && oldest !== undefined) values.delete(oldest);
}

function pageStart(now: number): number {
  return performance.now() < CHECKOUT_EVERY_MS ? Math.floor(performance.timeOrigin) : now;
}

export function createReplay(client: Client, options: ReplayOptions): Replay {
  const settings = replaySettings(options);
  const {
    log,
    replaysSessionSampleRate: sessionRate,
    replaysOnErrorSampleRate: errorRate = 0,
  } = client.telemetry.options;
  let current: Recording | undefined;
  let recorder: PageRecorder | undefined;
  let compressor: Compressor | undefined;
  let loading: Promise<void> | undefined;
  let sending: ReturnType<typeof setTimeout> | undefined;
  let checking: ReturnType<typeof setInterval> | undefined;
  let added = { since: 0, count: 0 };

  function failed(error: unknown): void {
    if (!globalThis.__PROBARA_NO_DEBUG__) log?.(`The replay failed: ${String(error)}`);
    attempt(() => options.onError?.(error));
  }

  const draw = (): ReplaySampled => {
    if (Math.random() < (sessionRate ?? 0)) return 'session';
    return errorRate > 0 ? 'buffer' : false;
  };

  function save(session: ReplaySession): void {
    if (settings.sticky) storeSession(session);
  }

  function add(event: { type: number; timestamp: number }): void {
    if (current === undefined || current.paused) return;
    if (event.type === META) current.playable = true;
    const fits = current.buffer.add(event);
    if (fits) {
      if (current.mode === 'session') sendSoon();
      return;
    }
    if (!globalThis.__PROBARA_NO_DEBUG__)
      log?.('The replay held too much of the page and was dropped');
    if (current.mode === 'session') {
      halt();
      return;
    }
    current.buffer.take();
    recorder?.checkout();
  }

  function addCustom(tag: string, payload: unknown, timestamp: number): void {
    if (current === undefined || current.paused) return;
    const now = Date.now();
    if (now - added.since >= CUSTOM_EVENTS_WINDOW_MS) added = { since: now, count: 0 };
    added.count += 1;
    if (added.count > MAX_CUSTOM_EVENTS) return;
    let event: ReplayRecordingEvent | null = { type: CUSTOM, timestamp, data: { tag, payload } };
    if (added.count === MAX_CUSTOM_EVENTS) {
      const throttled = { type: 'default', category: 'replay.throttled', timestamp: now / 1000 };
      event = { type: CUSTOM, timestamp: now, data: { tag: 'breadcrumb', payload: throttled } };
    } else if (options.beforeAddRecordingEvent !== undefined) {
      try {
        event = options.beforeAddRecordingEvent(event);
      } catch (error) {
        failed(error);
        return;
      }
    }
    if (event !== null) add(event);
  }

  function addBreadcrumb(crumb: object, at: number): void {
    addCustom('breadcrumb', { timestamp: at / 1000, ...crumb }, at);
  }

  function addSpan({ op, description, start, end, data }: ReplaySpan): void {
    if (current === undefined || start * 1000 < current.session.started) return;
    const payload = {
      op,
      description,
      startTimestamp: start,
      endTimestamp: end,
      ...(data === undefined ? {} : { data }),
    };
    addCustom('performanceSpan', payload, start);
  }

  function optionsEvent(now: number): string {
    const { privacy, network } = settings;
    const payload = {
      shouldRecordCanvas: canvasSamplerOf(client) !== undefined,
      sessionSampleRate: sessionRate ?? 0,
      errorSampleRate: errorRate,
      useCompressionOption: settings.compression,
      useCompression: compressor?.active === true,
      blockAllMedia: privacy.blockAllMedia,
      maskAllText: privacy.maskAllText,
      maskAllInputs: privacy.maskAllInputs,
      networkDetailHasUrls: network.allows.length > 0,
      networkCaptureBodies: network.bodies,
      networkRequestHasHeaders: network.requestHeaders.length > 0,
      networkResponseHasHeaders: network.responseHeaders.length > 0,
    };
    return JSON.stringify({ type: CUSTOM, timestamp: now, data: { tag: 'options', payload } });
  }

  function sendSoon(): void {
    sending ??= setTimeout(() => {
      sending = undefined;
      void send();
    }, settings.flushDelay);
  }

  function send(how: { force?: boolean; leaving?: boolean } = {}): Promise<void> {
    const recording = current;
    if (sending !== undefined) clearTimeout(sending);
    sending = undefined;
    if (recording === undefined) return Promise.resolve();
    recorder?.settle();
    const { session, buffer } = recording;
    const now = Date.now();
    if (buffer.empty) return Promise.resolve();
    if (
      !recording.playable ||
      (how.force !== true && now - session.started < settings.minDuration)
    ) {
      sendSoon();
      return Promise.resolve();
    }
    const memory = memorySpan(now);
    if (memory !== undefined) addSpan(memory);
    session.started = buffer.from ?? session.started;
    const segment = session.segment;
    session.segment += 1;
    save(session);
    const events = buffer.take();
    if (segment === 0) events.push(optionsEvent(now));
    const event: ReplayEvent = {
      type: 'replay_event',
      replay_id: session.id,
      replay_type: session.sampled === 'buffer' ? 'buffer' : 'session',
      segment_id: segment,
      replay_start_timestamp: session.started / 1000,
      timestamp: now / 1000,
      urls: recording.urls.splice(0),
      error_ids: [...recording.errors],
      trace_ids: [...recording.traces],
      segment_names: [...recording.names],
    };
    for (const links of [recording.errors, recording.traces, recording.names]) links.clear();
    const body = `[${events.join(',')}]`;
    const work = deliver(recording, event, body, how.leaving === true);
    client.telemetry.track(work);
    if (session.segment > MAX_SEGMENT_ID) halt();
    return work;
  }

  async function deliver(
    recording: Recording,
    event: ReplayEvent,
    body: string,
    leaving: boolean,
  ): Promise<void> {
    const plain = leaving && body.length <= MAX_LEAVING_BYTES ? plainBytes(body) : undefined;
    const bytes =
      plain !== undefined && plain.length <= MAX_LEAVING_BYTES
        ? plain
        : ((await compressor?.compress(body)) ?? plainBytes(body));
    const line = plainBytes(`{"segment_id":${String(event.segment_id)}}\n`);
    const recorded = new Uint8Array(line.length + bytes.length);
    recorded.set(line);
    recorded.set(bytes, line.length);
    const outcome = await client.sendReplaySegment(event, recorded);
    if (outcome === 'sent') recording.unsent = 0;
    if (outcome === 'waiting') recording.unsent += 1;
    if (outcome !== 'refused' && recording.unsent < MAX_UNSENT_IN_A_ROW) return;
    if (current !== recording) return;
    if (!globalThis.__PROBARA_NO_DEBUG__)
      log?.('The replay stopped: its segments could not be sent');
    halt();
  }

  function convert(): Promise<void> {
    if (current?.mode !== 'buffer') return Promise.resolve();
    if (!current.playable) {
      current.asked = true;
      return Promise.resolve();
    }
    current.buffer.trim(Date.now());
    current.mode = 'session';
    current.session.activity = Date.now();
    return send({ force: true });
  }

  function record(): void {
    if (current === undefined || recorder === undefined) return;
    current.paused = false;
    current.checkedOut = Date.now();
    if (!recorder.record()) {
      failed(new Error('this page cannot be recorded'));
      halt();
      return;
    }
    if (current.asked) client.telemetry.track(convert());
  }

  function open(session: ReplaySession, mode: ReplayRecordingMode): void {
    const now = Date.now();
    current = {
      session,
      mode,
      buffer: createReplayBuffer(),
      playable: false,
      asked: false,
      paused: false,
      checkedOut: now,
      unsent: 0,
      awaited: new Set(),
      errors: new Set(),
      traces: new Set(),
      names: new Set(),
      urls: [attempt(() => redactString(location.href)) ?? ''],
    };
    save(session);
    client.linkReplay({
      replayId: () => current?.session.id,
      buffering: () => current?.mode === 'buffer',
    });
    checking ??= setInterval(check, CHECK_EVERY_MS);
    compressor ??= createCompressor({
      enabled: settings.compression,
      workerUrl: settings.workerUrl,
    });
    if (recorder !== undefined) {
      record();
      return;
    }
    if (loading !== undefined) return;
    const load = loadReplayModule()
      .then((module) => {
        if (current === undefined || loading !== load) return;
        recorder = createPageRecorder(client, settings, module, {
          recorded: add,
          breadcrumb: addBreadcrumb,
          span: addSpan,
          active,
          navigated: (url) => current?.urls.push(url),
          dropped: () => current?.buffer.take(),
          mutated,
          route: () => [...(current?.names ?? [])].at(-1),
          failed,
        });
        record();
      })
      .catch((error: unknown) => {
        if (loading !== load) return;
        failed(error);
        halt();
      });
    loading = load;
    client.telemetry.track(load);
  }

  function leave(): void {
    current = undefined;
    loading = undefined;
    if (sending !== undefined) clearTimeout(sending);
    sending = undefined;
    clearInterval(checking);
    checking = undefined;
    client.linkReplay(undefined);
    recorder?.stop();
    recorder = undefined;
    compressor?.close();
    compressor = undefined;
  }

  function halt(): void {
    leave();
    storeSession(undefined);
  }

  function renew(sampled: ReplaySampled): void {
    const now = Date.now();
    const session = newSession(sampled, now, now);
    if (sampled === false) {
      leave();
      save(session);
      return;
    }
    open(session, sampled);
  }

  function expire(): void {
    const sampled = current?.session.sampled ?? false;
    void send({ force: true });
    renew((sessionRate ?? 0) > 0 || errorRate > 0 ? draw() : sampled);
  }

  function check(): void {
    if (current === undefined) return;
    const now = Date.now();
    const { session, mode, paused } = current;
    recorder?.check(now);
    if (mode === 'buffer') {
      current.buffer.trim(now);
      if (now - current.checkedOut < CHECKOUT_EVERY_MS) return;
      current.checkedOut = now;
      recorder?.checkout();
    } else if (!paused && now - session.started > settings.maxDuration) {
      expire();
    } else if (!paused && now - session.activity > IDLE_AFTER_MS) {
      void send({ force: true });
      current.paused = true;
      recorder?.pause();
    }
  }

  function active(at: number): void {
    if (current === undefined) return;
    const { session, mode, paused } = current;
    if (mode === 'session' && isExpired(session, at, settings.maxDuration)) {
      expire();
      return;
    }
    session.activity = at;
    save(session);
    if (paused) record();
  }

  function mutated(count: number): void {
    const { mutationLimit, mutationBreadcrumbLimit } = settings;
    const limit = count > mutationLimit;
    if (!limit && count <= mutationBreadcrumbLimit) return;
    addBreadcrumb(
      { type: 'default', category: 'replay.mutations', data: { count, limit } },
      Date.now(),
    );
    if (!limit) return;
    if (!globalThis.__PROBARA_NO_DEBUG__)
      log?.('The replay stopped: the page changed too much at once');
    if (current?.mode === 'session') void send({ force: true });
    halt();
  }

  function asksForBuffer(event: ProbaraEvent): boolean {
    if (event.exception === undefined || event.event_id === undefined) return false;
    try {
      if (options.beforeErrorSampling?.(event) === false) return false;
    } catch (error) {
      failed(error);
    }
    return Math.random() < errorRate;
  }

  client.listen({
    eventSent({ event_id: id, contexts }) {
      const link = contexts?.['replay'] as { replay_id?: unknown } | undefined;
      if (current === undefined || id === undefined) return;
      if (link?.replay_id !== current.session.id) return;
      remember(current.errors, id);
      const trace = (contexts?.['trace'] as { trace_id?: unknown } | undefined)?.trace_id;
      if (typeof trace === 'string') remember(current.traces, trace);
      if (current.awaited.delete(id)) void convert();
    },
    breadcrumbAdded(crumb: Breadcrumb) {
      if (!isOfTheApp(crumb)) return;
      addBreadcrumb(crumb, (crumb.timestamp ?? Date.now() / 1000) * 1000);
    },
    feedbackCaptured({ event_id: feedbackId }) {
      if (current === undefined) return;
      addBreadcrumb(
        { type: 'default', category: 'sentry.feedback', data: { feedbackId } },
        Date.now(),
      );
      void convert();
    },
    segmentEnded({ traceId, name }) {
      if (current === undefined) return;
      remember(current.traces, traceId);
      remember(current.names, name);
    },
  });

  listenToPage(client, {
    start() {
      if (sessionRate === undefined && errorRate === 0) {
        if (!globalThis.__PROBARA_NO_DEBUG__)
          log?.('No replay: set replaysSessionSampleRate or replaysOnErrorSampleRate');
        return;
      }
      const now = Date.now();
      const known = settings.sticky ? storedSession() : undefined;
      if (known === undefined || isExpired(known, now, settings.maxDuration)) {
        const sampled = draw();
        const session = newSession(sampled, pageStart(now), now);
        if (sampled === false) save(session);
        else open(session, sampled);
        return;
      }
      if (known.sampled === false) return;
      if (known.sampled === 'session' || known.segment > 0) {
        open(known, 'session');
      } else {
        open({ ...known, started: pageStart(now) }, 'buffer');
      }
    },
    hidden() {
      recorder?.settle({ hidden: true });
      if (current?.mode === 'session') void send({ leaving: true });
    },
    stop() {
      if (current?.mode === 'session') void send({ force: true });
      leave();
    },
  });

  return {
    start(sampled) {
      if (current !== undefined) {
        if (!globalThis.__PROBARA_NO_DEBUG__) log?.('A replay is being recorded already');
        return;
      }
      const now = Date.now();
      open(newSession(sampled, now, now), sampled);
    },
    async stop(flush) {
      if (current === undefined) return;
      const work = (flush ?? current.mode === 'session') ? send({ force: true }) : undefined;
      halt();
      await work;
    },
    async flush(continues) {
      if (current === undefined) return;
      await loading;
      if (current.mode === 'session') await send({ force: true });
      else if (continues) await convert();
      else {
        current.buffer.trim(Date.now());
        const work = send({ force: true });
        renew('buffer');
        await work;
      }
    },
    id: () => current?.session.id,
    mode: () => current?.mode,
    processEvent(event) {
      if ('type' in event || current === undefined) return event;
      if (isHydrationError(messagesOf(event))) {
        const url = attempt(() => redactString(location.href));
        addBreadcrumb(
          { type: 'default', category: 'replay.hydrate-error', data: { url } },
          Date.now(),
        );
      }
      if (current.mode === 'buffer') {
        if (!asksForBuffer(event)) return event;
        remember(current.awaited, event.event_id ?? '');
      }
      const link = { replay_id: current.session.id };
      return { ...event, contexts: { ...event.contexts, replay: link } };
    },
  };
}
