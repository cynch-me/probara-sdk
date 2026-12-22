/**
 * Continuous profiling, whatever takes the samples: when it runs, the chunks it is sent in, and what
 * links the spans and events of its time to it.
 */
import { createBuffer } from './buffer.js';
import type { Client } from './client.js';
import { getCurrentClient } from './current.js';
import { debugImagesOf } from './debug-ids.js';
import { randomId } from './ids.js';
import type { RecordingSpan } from './span.js';
import { isInApp } from './stack.js';
import { onSpanEnd, onSpanStart } from './tracing.js';
import type { ProbaraEvent } from './types.js';

/** The longest a chunk covers. */
export const PROFILE_CHUNK_MS = 60_000;
/** How long the profiler waits for another trace, as starting it stops the thread for a while. */
const NEXT_TRACE_MS = 5000;
const MIN_SAMPLES = 2;
const MAX_QUEUED_CHUNKS = 10;

export interface ProfileFrame {
  function: string;
  /** The file, as the frames of errors name it. */
  abs_path?: string;
  module?: string;
  lineno?: number;
  colno?: number;
}

interface Timed {
  /** Seconds since the epoch. */
  timestamp: number;
}

export interface Profile {
  frames: readonly ProfileFrame[];
  /** The indexes of the frames that ran, the innermost first; none while the thread was idle. */
  samples: readonly (Timed & { stack: readonly number[] })[];
  measurements?: Readonly<Record<string, Measurement>>;
}

export interface Measurement {
  unit: 'byte' | 'percent';
  values: readonly (Timed & { value: number })[];
}

/** What takes the samples on a platform. */
export interface ProfilerEngine {
  platform: 'javascript' | 'node';
  thread: { id: string; name: string };
  /** Follows only the first span of each trace, this long at most; every span unless given. */
  maxTraceMs?: number;
  /**
   * Takes samples until the function returned is called; throws where it cannot. Calls `full` when
   * it can hold no more. One recording begins before the one it follows ends.
   */
  record(full: () => void): () => Profile | Promise<Profile>;
}

export interface Profiling {
  /** Ends the running chunk now; the next one follows. */
  rotate(): void;
  /** Sends what was recorded and never starts again. */
  stop(): void;
}

interface Controls extends Profiling {
  start(): void;
  pause(): void;
  /** What links a span or an event to the profiler; nothing while it does not run. */
  link():
    { profilerId: string; thread: { 'thread.id': string; 'thread.name': string } } | undefined;
}

const running = /* @__PURE__ */ new WeakMap<Client, Controls>();

type Samples = Profile['samples'];

/** `samples` in order, in as many parts as chunks they fill. */
function partsOf(samples: Samples): Samples[] {
  const parts: Profile['samples'][number][][] = [];
  let end = -Infinity;
  for (const sample of [...samples].sort((a, b) => a.timestamp - b.timestamp)) {
    if (sample.timestamp >= end) {
      parts.push([]);
      end = sample.timestamp + PROFILE_CHUNK_MS / 1000;
    }
    parts.at(-1)?.push(sample);
  }
  return parts;
}

function measuredWithin(
  measurements: Profile['measurements'] = {},
  start: number,
  end: number,
): Record<string, Measurement> {
  return Object.fromEntries(
    Object.entries(measurements)
      .map(([name, { unit, values }]): [string, Measurement] => [
        name,
        {
          unit,
          values: values.filter(({ timestamp }) => timestamp >= start && timestamp <= end),
        },
      ])
      .filter(([, { values }]) => values.length > 0),
  );
}

/** The payload of a chunk with `samples` of `profile`; nothing when they show no code running. */
function payloadOf(
  { telemetry: { options, clean } }: Client,
  { platform, thread }: ProfilerEngine,
  profilerId: string,
  { frames, measurements }: Profile,
  samples: Samples,
): string | undefined {
  const frameIds = new Map<number, number>();
  const stackIds = new Map<readonly number[], number>();
  const files = new Map<string, string>();
  const fileOf = (path: string): string => {
    const known = files.get(path) ?? clean(path);
    files.set(path, known);
    return known;
  };
  const idIn = <T>(ids: Map<T, number>, key: T): number => {
    const id = ids.get(key) ?? ids.size;
    ids.set(key, id);
    return id;
  };
  const sent = samples.map(({ timestamp, stack }) => ({
    timestamp,
    stack_id: idIn(stackIds, stack),
    thread_id: thread.id,
  }));
  const stacks = [...stackIds.keys()].map((stack) => stack.map((frame) => idIn(frameIds, frame)));
  if (sent.length < MIN_SAMPLES || frameIds.size === 0) return undefined;
  const used = [...frameIds.keys()].flatMap((index) => frames[index] ?? []);
  const described = used.map(({ abs_path: path, ...frame }) => ({
    ...frame,
    ...(path === undefined ? {} : { abs_path: fileOf(path), filename: fileOf(path) }),
    in_app: path !== undefined && isInApp(path),
  }));
  const images = debugImagesOf(files.keys()).map((image) => ({
    ...image,
    code_file: fileOf(image.code_file),
  }));
  const measured = measuredWithin(
    measurements,
    sent[0]?.timestamp ?? 0,
    sent.at(-1)?.timestamp ?? 0,
  );
  return JSON.stringify({
    version: '2',
    chunk_id: randomId(),
    profiler_id: profilerId,
    platform,
    release: options.release ?? '',
    environment: options.environment ?? 'production',
    client_sdk: { name: options.sdk.name, version: options.sdk.version },
    ...(images.length === 0 ? {} : { debug_meta: { images } }),
    ...(Object.keys(measured).length === 0 ? {} : { measurements: measured }),
    profile: {
      frames: described,
      stacks,
      samples: sent,
      thread_metadata: { [thread.id]: { name: thread.name } },
    },
  });
}

function createControls(client: Client, engine: ProfilerEngine): Controls {
  const host = client.telemetry;
  const { profileSessionSampleRate = 0, profileLifecycle, log } = host.options;
  const profilerId = randomId();
  const thread = { 'thread.id': engine.thread.id, 'thread.name': engine.thread.name };
  const traced = profileLifecycle === 'trace';
  let allowed = host.random() < profileSessionSampleRate;
  /** Ends the running recording; samples after the time given are left out. */
  let end: ((until?: number) => void) | undefined;
  /** The spans the profiler runs for, and what stops their time limit. */
  const followed = new Map<string, () => void>();
  /** The spans open while nothing runs, which a recording can still begin in. */
  const open = new Map<string, WeakRef<RecordingSpan>>();
  let lastTrace: { ended: number; cancel: () => void } | undefined;

  const chunks = createBuffer<string>({
    maxItems: 1,
    maxBytes: Infinity,
    maxQueued: MAX_QUEUED_CHUNKS,
    schedule: host.schedule,
    isBusy: () => host.isBusy(),
    whenFree: (callback) => {
      host.whenFree(callback);
    },
    send(items) {
      for (const { value } of items) {
        host.send([
          { header: { type: 'profile_chunk', platform: engine.platform }, payload: value },
        ]);
      }
    },
    overflow() {
      host.record('buffer_overflow', 'profile_chunk', 1);
    },
  });

  async function deliver(stop: () => Profile | Promise<Profile>, until: number): Promise<void> {
    try {
      const profile = await stop();
      const samples = profile.samples.filter(({ timestamp }) => timestamp <= until);
      for (const part of partsOf(samples)) {
        const value = payloadOf(client, engine, profilerId, profile, part);
        if (value !== undefined) chunks.add({ value, size: value.length });
      }
    } catch {
      host.record('internal_sdk_error', 'profile_chunk', 1);
    }
  }

  function begin(): void {
    if (!allowed || end !== undefined) return;
    try {
      const stop = engine.record(rotate);
      const cancel = host.schedule(rotate, PROFILE_CHUNK_MS);
      end = (until = Infinity) => {
        cancel();
        host.track(deliver(stop, until));
      };
    } catch (error) {
      allowed = false;
      log?.(`Profiling is off: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function finish(until?: number): void {
    const ending = end;
    end = undefined;
    ending?.(until);
  }

  function rotate(): void {
    if (lastTrace !== undefined) {
      finishTraces();
      return;
    }
    const ending = end;
    if (ending === undefined) return;
    end = undefined;
    begin();
    ending();
  }

  function finishTraces(): void {
    if (lastTrace === undefined) return;
    const { ended, cancel } = lastTrace;
    lastTrace = undefined;
    cancel();
    finish(ended);
  }

  function follow(id: string): void {
    lastTrace?.cancel();
    lastTrace = undefined;
    const limit = engine.maxTraceMs;
    followed.set(
      id,
      limit === undefined
        ? () => undefined
        : host.schedule(() => {
            leave(id);
          }, limit),
    );
    begin();
  }

  function leave(id: string): void {
    const cancel = followed.get(id);
    if (cancel === undefined) return;
    cancel();
    followed.delete(id);
    if (followed.size > 0 || end === undefined) return;
    lastTrace = { ended: host.timestamp(), cancel: host.schedule(finishTraces, NEXT_TRACE_MS) };
  }

  const link: Controls['link'] = () =>
    end === undefined || lastTrace !== undefined ? undefined : { profilerId, thread };

  function linkSpan(span: RecordingSpan): void {
    if (link() !== undefined) span.setAttributes({ 'sentry.profiler_id': profilerId, ...thread });
  }

  const stopListening = allowed
    ? [
        onSpanStart(client, (span) => {
          const { spanId } = span.spanContext();
          if (traced) {
            if (engine.maxTraceMs === undefined || span.segment === span) follow(spanId);
          } else if (end === undefined) open.set(spanId, new WeakRef(span));
          linkSpan(span);
        }),
        onSpanEnd(client, (span) => {
          const { spanId } = span.spanContext();
          open.delete(spanId);
          leave(spanId);
        }),
      ]
    : [];
  if (!allowed) log?.('Profiling is off for this session: profileSessionSampleRate left it out');
  host.addDrain(finishTraces);

  function ignored(): boolean {
    if (traced) log?.("startProfiler and stopProfiler do nothing with profileLifecycle: 'trace'");
    return traced;
  }

  return {
    link,
    rotate,
    start() {
      if (ignored()) return;
      begin();
      for (const span of open.values()) {
        const held = span.deref();
        if (held !== undefined) linkSpan(held);
      }
      if (end !== undefined) open.clear();
    },
    pause() {
      if (!ignored()) finish();
    },
    stop() {
      allowed = false;
      for (const stop of stopListening) stop();
      for (const cancel of followed.values()) cancel();
      followed.clear();
      lastTrace?.cancel();
      finish(lastTrace?.ended);
      lastTrace = undefined;
    },
  };
}

/** Profiles what `client` runs with `engine`, as its options say. */
export function startProfiling(client: Client, engine: ProfilerEngine): Profiling {
  const controls = createControls(client, engine);
  running.set(client, controls);
  return controls;
}

/** `event` with the profiler that runs and the thread it happened in. */
export function linkToProfile(client: Client, event: ProbaraEvent): ProbaraEvent {
  const link = running.get(client)?.link();
  if (link === undefined) return event;
  const { profile, trace } = event.contexts ?? {};
  return {
    ...event,
    contexts: {
      ...event.contexts,
      profile: { profiler_id: link.profilerId, ...profile },
      trace: { ...trace, data: { ...link.thread, ...(trace?.['data'] as object | undefined) } },
    },
  };
}

function controlsNow(): Controls | undefined {
  const client = getCurrentClient();
  return client === undefined ? undefined : running.get(client);
}

/** Starts and stops the profiler by hand, with `profileLifecycle: 'manual'`. */
export const profiler = {
  /** Records until `stopProfiler`, when this session is profiled. */
  startProfiler(): void {
    controlsNow()?.start();
  },
  /** Stops recording and sends what was recorded. */
  stopProfiler(): void {
    controlsNow()?.pause();
  },
};
