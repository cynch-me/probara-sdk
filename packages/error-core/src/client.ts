/**
 * The error client: captures errors and messages into events with the scope added, filters them on
 * the client as the SDK options say, and sends them as envelopes, silently: a failure never
 * reaches the app. When the server asks for the replay of an event, the replay provider begins
 * uploading it continuously, in segments.
 */
import {
  checkInIdOf,
  checkInPayload,
  isThenable,
  type CheckIn,
  type MonitorConfig,
} from './check-in.js';
import { wellFormed, type Attributes } from './attributes.js';
import { resolveDataCollection } from './data-collection.js';
import { withDebugImages } from './debug-ids.js';
import { createDiscards } from './discards.js';
import { parseDsn, type Dsn } from './dsn.js';
import { utf8, type EnvelopeItem } from './envelope.js';
import { exceptionValues } from './exception.js';
import type { EventProcessor, Integration } from './integration.js';
import {
  feedbackContext,
  feedbackPlatform,
  opaqueUser,
  type FeedbackInput,
  type FeedbackPayload,
} from './feedback.js';
import {
  DEFAULT_DENY_URLS,
  DEFAULT_IGNORE_ERRORS,
  matches,
  messagesOf,
  urlOf,
  type Pattern,
} from './filters.js';
import { randomId } from './ids.js';
import { DEFAULT_NORMALIZE_DEPTH, normalize, truncate } from './normalize.js';
import type { TelemetryOptions } from './options.js';
import { newPropagationContext, type PropagationContext } from './propagation.js';
import type { DynamicSamplingContext, TraceContext } from './propagation.js';
import { Scope, type ScopeData } from './scope.js';
import { createScopes, type ScopeIsolation } from './scopes.js';
import { sessionPayload, type Session, type SessionAggregate } from './session.js';
import { parseStackTrace } from './stack.js';
import type { TelemetryHost } from './telemetry-host.js';
import {
  createMemoryStore,
  createTransport,
  defaultSchedule,
  type DataCategory,
  type DiscardReason,
  type EnvelopeStore,
  type Schedule,
  type SendRequest,
} from './transport.js';
import type {
  Attachment,
  Breadcrumb,
  EventHint,
  ExceptionValue,
  Level,
  Platform,
  ProbaraEvent,
  SdkInfo,
  User,
} from './types.js';

/** The largest attachment sent; a larger one is left out, as the server would drop it. */
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
/** The most attachment bytes sent with one event; the attachments past it are left out. */
export const MAX_EVENT_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const MICROSECONDS = 1000;
const MAX_CLOCK_DRIFT_MS = 1000;

/** Breadcrumbs kept unless `maxBreadcrumbs` says otherwise. */
export const DEFAULT_MAX_BREADCRUMBS = 100;

/** The most events sent in `RATE_LIMIT_WINDOW_MS`; the others are dropped. */
export const RATE_LIMIT_EVENTS = 10;
export const RATE_LIMIT_WINDOW_MS = 60_000;

/** How long the browser waits before asking again for a replay offer the server holds as pending. */
export const REPLAY_OFFER_RETRY_DELAYS_MS: readonly number[] = Object.freeze([
  1000, 2000, 4000, 8000,
]);

/** How long sending pauses after a `429` without a readable `Retry-After`. */
export const DEFAULT_RETRY_AFTER_MS = 60_000;

/** The replay of the tab, uploaded continuously once the server asks for it. */
export interface ReplayProvider {
  /** The id of the replay being recorded, which every event carries; `undefined` while none records. */
  replayId(): string | undefined;
  /** The replay is being uploaded in segments: no offer is sent and nothing new begins. */
  continuous(): boolean;
  /** The server asked for the replay of `eventId`: uploads it from now on, segment by segment. */
  begin(eventId: string): void;
  /** The gzip-compressed last minute, sent with user feedback; `null` when none is held. */
  take(): Promise<Uint8Array | null>;
  /** Begins uploading after each sent event, without waiting for the server to ask. */
  eager?(): boolean;
}

/** One piece of a continuous replay; times are milliseconds since the epoch. */
export interface ReplaySegment {
  replayId: string;
  /** From 0, one more for each segment of the replay. */
  segmentId: number;
  /** Segment 0 only: the event the server asked the replay for. */
  eventId?: string;
  start: number;
  end: number;
  /** Gzip-compressed NDJSON of the replay's events. */
  payload: Uint8Array;
}

/** `continue`: the server took the segment; `stop`: it ended the replay; `failed`: not sent. */
export type ReplaySegmentOutcome = 'continue' | 'stop' | 'failed';

export interface ClientOptions extends TelemetryOptions {
  dsn: string;
  platform: Platform;
  sdk: SdkInfo;
  /** Sends an envelope; resolves what came back, or rejects when nothing did. */
  send: SendRequest;
  release?: string;
  dist?: string;
  environment?: string;
  /** Envelopes go through this URL of the app, so their header carries the DSN. */
  tunnel?: string;
  /** The share of events sent, from 0 to 1; all of them unless given. */
  sampleRate?: number;
  /** Errors and messages never sent, on top of `DEFAULT_IGNORE_ERRORS`. */
  ignoreErrors?: readonly Pattern[];
  /** Only errors thrown from these files are sent, when given. */
  allowUrls?: readonly Pattern[];
  /** Errors thrown from these files are never sent, on top of `DEFAULT_DENY_URLS`. */
  denyUrls?: readonly Pattern[];
  /** Changes an event before it is sent, or drops it with `null`. */
  beforeSend?: (event: ProbaraEvent, hint: EventHint) => ProbaraEvent | null;
  /** Changes a breadcrumb before it is kept, or drops it with `null`. */
  beforeBreadcrumb?: (breadcrumb: Breadcrumb, hint?: unknown) => Breadcrumb | null;
  maxBreadcrumbs?: number;
  initialScope?: ScopeData;
  /** Sends the user's email and IP address; off unless true. */
  sendDefaultPii?: boolean;
  /** How deep extra, contexts, user and breadcrumb data are kept: 3 unless given, 0 for all. */
  normalizeDepth?: number;
  /** The longest messages, exception values, breadcrumb messages and request URLs sent. */
  maxValueLength?: number;
  /** Adds the stack of the call to messages and to values that are not errors. */
  attachStacktrace?: boolean;
  /** Sends the counts of the events the SDK dropped: on unless false. */
  sendClientReports?: boolean;
  /** Where the SDK says what it does with events, for `debug`. */
  log?: (message: string) => void;
  /** Removes secrets from text: messages, exception values and breadcrumb messages. */
  scrub?: (text: string) => string;
  /** Adds what the platform knows (contexts, request) to each event. */
  enrich?: (event: ProbaraEvent) => ProbaraEvent;
  replay?: ReplayProvider;
  /**
   * Gives each event a new trace unless its scope or itself sets one, for a server whose events
   * outside a request are unrelated; one trace per client unless true.
   */
  traceEachEvent?: boolean;
  /**
   * The integrations the client runs, listed in `sdk.integrations`. The core's own parts are on
   * unless the list is given without them: `InboundFilters` (the default ignored errors and denied
   * URLs), `Dedupe` and `LinkedErrors` (causes and `AggregateError` errors).
   */
  integrations?: readonly Integration[];
  /** Sees each event that passed the filters, sampling and `beforeSend`, before it is sent. */
  onCaptured?: (event: ProbaraEvent) => void;
  /**
   * Called with the id of each event handed to the transport, after the filters, sampling,
   * `beforeSend` and the rate limits, and the isolation scope it was captured in.
   */
  onSent?: (eventId: string, isolationScope: Scope) => void;
  /** Hands out the scope of the running task; without it, one scope holds for the whole page. */
  isolation?: ScopeIsolation;
  /** The most events sent a minute: `RATE_LIMIT_EVENTS` unless given. */
  maxEventsPerMinute?: number;
  /** Where envelopes that failed to send wait for their retry: in memory unless given. */
  store?: EnvelopeStore;
  /** Where the envelopes of spans, logs and metrics wait, so that they never displace errors. */
  telemetryStore?: EnvelopeStore;
  /** Added to every log and metric, such as the name of the server. */
  telemetryAttributes?: () => Attributes;
  /** Added to the first span of each trace, such as the browser and its system. */
  segmentAttributes?: () => Attributes;
  /** Where the app is, for `tracesSampler`. */
  location?: () => unknown;
  /** Whether the platform is online; envelopes wait in the store while it is not. */
  isOnline?: () => boolean;
  schedule?: Schedule;
  now?: () => number;
  random?: () => number;
}

export interface Client {
  readonly dsn: Dsn;
  /** The scope of the events captured outside `withScope`. */
  readonly scope: Scope;
  /** The scope of the page, or of the request running. */
  readonly isolationScope: Scope;
  /** The scope under every other: what it holds goes with everything captured. */
  readonly globalScope: Scope;
  readonly telemetry: TelemetryHost;
  /** Changes the current scope for good, also when a span started since runs with a copy of it. */
  updateScope(change: (scope: Scope) => void): void;
  captureException(exception: unknown, hint?: EventHint): string;
  captureMessage(message: string, level?: Level, hint?: EventHint): string;
  captureEvent(event: ProbaraEvent, hint?: EventHint): string;
  addBreadcrumb(breadcrumb: Breadcrumb, hint?: unknown): void;
  /** Runs `callback` with a copy of the scope, which the events it captures get. */
  withScope<T>(callback: (scope: Scope) => T): T;
  /** Runs `callback` with a copy of the scope as the isolation scope of what it runs. */
  withIsolationScope<T>(callback: (scope: Scope) => T): T;
  /** The id of the last event captured. */
  lastEventId(): string | undefined;
  /** The trace events carry in `contexts.trace` unless their scope or themselves set one. */
  traceContext(): TraceContext;
  /** Starts a new trace, such as on a page navigation, or continues `context`. */
  startTrace(context?: PropagationContext): void;
  /**
   * Sends user feedback, with the scope's tags and opaque user, and the replay of the session in
   * the same envelope when `withReplay` asks and one is held and allowed; returns its id, empty
   * for an empty message.
   */
  captureFeedback(input: FeedbackInput): string;
  /**
   * Offers the replay `replayId` for `eventId`, an event another SDK sent (a server's), and begins
   * uploading it continuously when the server asks for it. Nothing while the replay is uploaded
   * continuously, an offer for `eventId` is in flight, or replays are rate limited.
   */
  offerReplay(eventId: string, replayId: string): void;
  /**
   * Sends a segment of a continuous replay; a failed one is kept for a retry only with `persist`.
   * Nothing is sent while replays are rate limited.
   */
  sendReplaySegment(
    segment: ReplaySegment,
    options?: { persist?: boolean },
  ): Promise<ReplaySegmentOutcome>;
  /** Sends an update of a release health session; never without a release. */
  captureSession(session: Session): void;
  /** Sends request sessions counted per minute; never without a release, nor when empty. */
  captureSessionAggregates(aggregates: readonly SessionAggregate[]): void;
  /** Sends the counts of dropped events as a client report, when there are any. */
  sendClientReport(): void;
  /**
   * Sends a cron monitoring check-in, creating or updating the monitor with `monitorConfig`;
   * returns its `check_in_id`: `checkIn.checkInId` when it closes one, a new one otherwise.
   */
  captureCheckIn(checkIn: CheckIn, monitorConfig?: MonitorConfig): string;
  /**
   * Runs `callback` between an `in_progress` check-in and an `ok` or `error` one with its
   * duration, awaiting it when it returns a promise; returns what it returns and rethrows.
   */
  withMonitor<T>(monitorSlug: string, callback: () => T, monitorConfig?: MonitorConfig): T;
  /** Sends the envelopes waiting for a retry now. */
  retryQueued(): Promise<void>;
  /** Stops retrying the envelopes waiting in the store; they stay there. */
  stopRetries(): void;
  /** Resolves once everything captured so far was sent or dropped. */
  flush(): Promise<void>;
  /** Runs `processor` on every event, after the integrations and before the scope's processors. */
  addEventProcessor(processor: EventProcessor): void;
  /** Sets up `integration` and runs it on the next events; one of the same name is replaced. */
  addIntegration(integration: Integration): void;
  /** The integration named `name`, when the client runs one. */
  getIntegrationByName(name: string): Integration | undefined;
}

type BreadcrumbsField = ProbaraEvent['breadcrumbs'] | Breadcrumb[];

/** The breadcrumbs of an event given as `{ values }` or, as other SDKs allow, as a list. */
function breadcrumbList(field: BreadcrumbsField): Breadcrumb[] {
  if (Array.isArray(field)) return field;
  return Array.isArray(field?.values) ? field.values : [];
}

/** What makes two events the same for the dedupe: messages and the frames that threw. */
function signatureOf(event: ProbaraEvent): string {
  return JSON.stringify([
    event.message,
    event.exception?.values.map((value) => [
      value.type,
      value.value,
      value.stacktrace?.frames.map((frame) => [
        frame.filename,
        frame.function,
        frame.lineno,
        frame.colno,
      ]),
    ]),
  ]);
}

/** The envelope items of `attachments`, without those over the size caps. */
function attachmentItems(attachments: readonly Attachment[]): EnvelopeItem[] {
  const items: EnvelopeItem[] = [];
  let total = 0;
  for (const attachment of attachments) {
    const payload = typeof attachment.data === 'string' ? utf8(attachment.data) : attachment.data;
    if (payload.length > MAX_ATTACHMENT_BYTES) continue;
    if (total + payload.length > MAX_EVENT_ATTACHMENT_BYTES) continue;
    total += payload.length;
    items.push({
      header: {
        type: 'attachment',
        filename: attachment.filename,
        ...(attachment.contentType === undefined ? {} : { content_type: attachment.contentType }),
        attachment_type: 'event.attachment',
      },
      payload,
    });
  }
  return items;
}

function replayAnswer(body: unknown): unknown {
  return typeof body === 'object' && body !== null
    ? (body as { replay?: unknown }).replay
    : undefined;
}

function withReplayId(event: ProbaraEvent, replayId: string | undefined): ProbaraEvent {
  if (replayId === undefined || event.contexts?.['replay']?.['replay_id'] !== undefined)
    return event;
  return {
    ...event,
    contexts: {
      ...event.contexts,
      replay: { ...event.contexts?.['replay'], replay_id: replayId },
    },
  };
}

function withTrace(event: ProbaraEvent, trace: TraceContext): ProbaraEvent {
  if (event.contexts?.['trace'] !== undefined) return event;
  return { ...event, contexts: { ...event.contexts, trace: { ...trace } } };
}

function replayRequested(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const { id, replay } = body as { id?: unknown; replay?: unknown };
  return replay === 'requested' && typeof id === 'string' ? id : null;
}

function withoutPii(user: User): User {
  const out: User = { ...user };
  delete out.email;
  delete out.ip_address;
  return out;
}

interface Clock {
  timeOrigin: number;
  now(): number;
}

/** Milliseconds since the epoch, unless a suspended machine left the precise clock behind. */
function preciseNow(): number {
  const wall = Date.now();
  const clock = (globalThis as unknown as { performance?: Clock }).performance;
  if (clock === undefined) return wall;
  const precise = clock.timeOrigin + clock.now();
  return Math.abs(precise - wall) > MAX_CLOCK_DRIFT_MS ? wall : precise;
}

function callerFrames(synthetic: Error | undefined) {
  if (typeof synthetic?.stack !== 'string') return [];
  return parseStackTrace(synthetic.stack).slice(0, -1);
}

/** A client for `options.dsn`; `null` when the DSN cannot be read, so the SDK stays off. */
export function createClient(options: ClientOptions): Client | null {
  const dsn = parseDsn(options.dsn);
  if (dsn === null) return null;
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? Math.random;
  const scrub = options.scrub ?? ((text: string) => text);
  const log = options.log ?? (() => undefined);
  const maxBreadcrumbs = Math.max(0, options.maxBreadcrumbs ?? DEFAULT_MAX_BREADCRUMBS);
  const normalizeDepth = options.normalizeDepth ?? DEFAULT_NORMALIZE_DEPTH;
  const installed = new Map<string, Integration>();
  for (const integration of options.integrations ?? []) {
    installed.delete(integration.name);
    installed.set(integration.name, integration);
  }
  const coreOn = (name: string): boolean =>
    options.integrations === undefined || installed.has(name);
  const inboundFilters = coreOn('InboundFilters');
  const ignoreErrors = [
    ...(inboundFilters ? DEFAULT_IGNORE_ERRORS : []),
    ...(options.ignoreErrors ?? []),
  ];
  const denyUrls = [...(inboundFilters ? DEFAULT_DENY_URLS : []), ...(options.denyUrls ?? [])];
  const processors: EventProcessor[] = [];
  const dedupe = coreOn('Dedupe');
  const linkedErrors = coreOn('LinkedErrors');
  const scopes = createScopes({
    initialScope: options.initialScope,
    isolation: options.isolation,
    separateTraces: options.traceEachEvent === true,
    random,
  });
  const scopeNow = (): Scope => scopes.now();
  const quietScope = new Scope().setActiveSpan(null).setTracingSuppressed(true);
  const schedule = options.schedule ?? defaultSchedule;
  const sendDefaultPii = options.sendDefaultPii === true;
  const maxEvents = options.maxEventsPerMinute ?? RATE_LIMIT_EVENTS;
  const captured = new WeakSet<object>();
  const discards = createDiscards();
  const drains: (() => void)[] = [];
  let waitingForRoom: (() => void)[] = [];
  let previous: string | undefined;
  let lastEventId: string | undefined;
  const sentAt: number[] = [];
  const pending = new Set<Promise<void>>();

  function record(reason: DiscardReason, category: DataCategory, quantity = 1): void {
    log(`Dropped ${String(quantity)} ${category} (${reason})`);
    if (options.sendClientReports === false) return;
    discards.add(reason, category, quantity);
  }

  const transport = createTransport({
    request: (body) => scopes.run(quietScope, () => options.send(body)),
    record,
    store: options.store ?? createMemoryStore(),
    telemetryStore: options.telemetryStore ?? createMemoryStore(),
    onRoom() {
      const waiting = waitingForRoom;
      waitingForRoom = [];
      for (const callback of waiting) callback();
    },
    schedule,
    now,
    random,
    ...(options.isOnline === undefined ? {} : { isOnline: options.isOnline }),
  });

  function envelopeHeader(eventId?: string): Record<string, unknown> {
    return {
      ...(eventId === undefined ? {} : { event_id: eventId }),
      sent_at: new Date(now()).toISOString(),
      sdk: options.sdk,
      ...(options.tunnel === undefined ? {} : { dsn: options.dsn }),
    };
  }

  function track(work: Promise<unknown>): void {
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    pending.add(settled);
    void settled.finally(() => pending.delete(settled));
  }

  function filtered(event: ProbaraEvent): boolean {
    if (messagesOf(event).some((message) => matches(message, ignoreErrors))) return true;
    const url = urlOf(event);
    if (url === undefined) return false;
    if (matches(url, denyUrls)) return true;
    return (
      options.allowUrls !== undefined &&
      options.allowUrls.length > 0 &&
      !matches(url, options.allowUrls)
    );
  }

  function rateLimited(at: number): boolean {
    while (sentAt.length > 0 && (sentAt[0] ?? 0) <= at - RATE_LIMIT_WINDOW_MS) sentAt.shift();
    if (sentAt.length >= maxEvents) return true;
    sentAt.push(at);
    return false;
  }

  function cleaned(text: string): string {
    return truncate(scrub(text), options.maxValueLength);
  }

  function normalized(event: ProbaraEvent): ProbaraEvent {
    if (normalizeDepth <= 0) return event;
    const out = { ...event };
    if (out.extra !== undefined)
      out.extra = normalize(out.extra, normalizeDepth) as Record<string, unknown>;
    if (out.contexts !== undefined) {
      const { flags, ...others } = out.contexts;
      out.contexts = {
        ...(normalize(others, normalizeDepth) as Record<string, Record<string, unknown>>),
        ...(flags === undefined ? {} : { flags }),
      };
    }
    if (out.user !== undefined) out.user = normalize(out.user, normalizeDepth) as User;
    if (out.breadcrumbs !== undefined) {
      out.breadcrumbs = {
        values: out.breadcrumbs.values.map((crumb) =>
          crumb.data === undefined
            ? crumb
            : { ...crumb, data: normalize(crumb.data, normalizeDepth) as Record<string, unknown> },
        ),
      };
    }
    return out;
  }

  function scrubbed(event: ProbaraEvent): ProbaraEvent {
    const out = { ...event };
    if (out.message !== undefined) out.message = cleaned(out.message);
    if (out.exception !== undefined) {
      out.exception = {
        values: out.exception.values.map((value) =>
          value.value === undefined ? value : { ...value, value: cleaned(value.value) },
        ),
      };
    }
    if (out.breadcrumbs !== undefined) {
      out.breadcrumbs = {
        values: out.breadcrumbs.values.map((crumb) =>
          crumb.message === undefined ? crumb : { ...crumb, message: cleaned(crumb.message) },
        ),
      };
    }
    if (out.request?.url !== undefined) {
      out.request = { ...out.request, url: truncate(out.request.url, options.maxValueLength) };
    }
    if (out.user !== undefined && !telemetry.dataCollection.userInfo) {
      out.user = withoutPii(out.user);
    }
    return out;
  }

  async function deliver(
    event: ProbaraEvent,
    eventId: string,
    attachments: readonly Attachment[],
  ): Promise<void> {
    log(`Sending event ${eventId}`);
    const response = await transport.send(envelopeHeader(eventId), [
      { header: { type: 'event' }, payload: JSON.stringify(event) },
      ...attachmentItems(attachments),
    ]);
    log(
      response === undefined
        ? `Could not send event ${eventId}: no response`
        : `Sent event ${eventId}: HTTP ${String(response.status)}`,
    );
    if (response === undefined || response.status < 200 || response.status >= 300) return;
    const replay = options.replay;
    const requested =
      replayRequested(response.body) ?? (replay?.eager?.() === true ? eventId : null);
    if (requested === null || replay === undefined || replay.continuous()) return;
    replay.begin(requested);
  }

  const offering = new Set<string>();

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      schedule(resolve, ms);
    });
  }

  async function offer(replay: ReplayProvider, eventId: string, replayId: string): Promise<void> {
    const header = { ...envelopeHeader(eventId), replay_id: replayId };
    for (let attempt = 0; ; attempt += 1) {
      if (replay.continuous()) return;
      if (transport.isLimited('replay')) {
        record('ratelimit_backoff', 'replay');
        return;
      }
      const response = await transport.send({ ...header, sent_at: new Date(now()).toISOString() }, [
        { header: { type: 'replay_offer' }, payload: '{}' },
      ]);
      const answer = replayAnswer(response?.body);
      if (answer === 'requested') {
        if (!replay.continuous()) replay.begin(eventId);
        return;
      }
      const delay = REPLAY_OFFER_RETRY_DELAYS_MS[attempt];
      if (answer !== 'pending' || delay === undefined) return;
      await wait(delay);
    }
  }

  async function deliverFeedback(
    payload: FeedbackPayload,
    withReplay: boolean,
    attachments: readonly Attachment[],
  ): Promise<void> {
    if (transport.isLimited('feedback')) {
      record('ratelimit_backoff', 'feedback');
      return;
    }
    const items: EnvelopeItem[] = [];
    const replay = options.replay;
    if (withReplay && replay !== undefined && !transport.isLimited('replay')) {
      const bytes = await replay.take();
      if (bytes !== null && bytes.length > 0) {
        payload.contexts.feedback.replay_id = randomId();
        items.push({
          header: { type: 'replay', content_type: 'application/gzip' },
          payload: bytes,
        });
      }
    }
    items.unshift({ header: { type: 'feedback' }, payload: JSON.stringify(payload) });
    items.push(...attachmentItems(attachments));
    await transport.send(envelopeHeader(payload.event_id), items);
  }

  function process(input: ProbaraEvent, hint: EventHint, scope: Scope): string {
    const eventId = input.event_id ?? randomId();
    lastEventId = eventId;
    try {
      const at = now();
      let event: ProbaraEvent = {
        level: 'error',
        ...input,
        event_id: eventId,
        timestamp: input.timestamp ?? at / 1000,
        platform: options.platform,
        sdk: sdkWithIntegrations(),
      };
      const given = input.breadcrumbs as BreadcrumbsField;
      if (given !== undefined) {
        const crumbs = breadcrumbList(given);
        if (crumbs.length > 0) event.breadcrumbs = { values: crumbs };
        else delete event.breadcrumbs;
      }
      if (options.release !== undefined) event.release ??= options.release;
      if (options.dist !== undefined) event.dist ??= options.dist;
      if (options.environment !== undefined) event.environment ??= options.environment;
      event = scopes.applyTo(event, scope);
      if (options.enrich !== undefined) event = options.enrich(event);
      event = withTrace(event, scopes.eventTrace(scope));
      event = withReplayId(event, options.replay?.replayId());
      event = withDebugImages(event);
      const kept = processed(event, hint, scope);
      if (kept === null) {
        record('event_processor', 'error');
        return eventId;
      }
      event = scrubbed(normalized(kept));
      if (filtered(event)) {
        record('event_processor', 'error');
        return eventId;
      }
      if (options.sampleRate !== undefined && random() >= options.sampleRate) {
        record('sample_rate', 'error');
        return eventId;
      }
      const signature = signatureOf(event);
      if (dedupe && signature === previous) {
        record('event_processor', 'error');
        return eventId;
      }
      if (options.beforeSend !== undefined) {
        let changed: ProbaraEvent | null;
        try {
          changed = options.beforeSend(event, hint);
        } catch {
          changed = null;
        }
        if (changed === null) {
          record('before_send', 'error');
          return eventId;
        }
        event = changed;
      }
      previous = signature;
      options.onCaptured?.(event);
      if (rateLimited(at)) {
        record('ratelimit_backoff', 'error');
        return eventId;
      }
      const attachments = [
        ...scopes.global.getAttachments(),
        ...scope.getAttachments(),
        ...(hint.attachments ?? []),
      ];
      track(deliver(event, eventId, attachments));
    } catch {
      record('internal_sdk_error', 'error');
      return eventId;
    }
    if (options.onSent !== undefined && !transport.isLimited('error')) {
      try {
        options.onSent(eventId, scopes.isolationOf(scope));
      } catch {
        log('onSent threw');
      }
    }
    return eventId;
  }

  function sdkWithIntegrations(): SdkInfo {
    return installed.size === 0
      ? options.sdk
      : { ...options.sdk, integrations: [...installed.keys()] };
  }

  function processed(event: ProbaraEvent, hint: EventHint, scope: Scope): ProbaraEvent | null {
    const steps: ((current: ProbaraEvent) => ProbaraEvent | null)[] = [
      ...[...installed.values()].flatMap((integration) => {
        const processEvent = integration.processEvent?.bind(integration);
        return processEvent === undefined
          ? []
          : [(current: ProbaraEvent) => processEvent(current, hint, client)];
      }),
      ...[...processors, ...scopes.global.getEventProcessors(), ...scope.getEventProcessors()].map(
        (processor) => (current: ProbaraEvent) => processor(current, hint),
      ),
    ];
    let current: ProbaraEvent = event;
    for (const step of steps) {
      let next: ProbaraEvent | null;
      try {
        next = step(current);
      } catch {
        log('An event processor threw; the event goes on unchanged by it');
        next = current;
      }
      if (next === null) {
        log(`Dropped event ${current.event_id ?? ''}: an event processor returned null`);
        return null;
      }
      current = next;
    }
    return current;
  }

  function withStack(values: ExceptionValue[], hint: EventHint): ExceptionValue[] {
    if (options.attachStacktrace !== true) return values;
    const [first, ...rest] = values;
    if (first === undefined || first.stacktrace !== undefined) return values;
    const frames = callerFrames(hint.syntheticException);
    return frames.length === 0 ? values : [{ ...first, stacktrace: { frames } }, ...rest];
  }

  function stackOf(hint: EventHint | undefined, synthetic: Error | undefined): EventHint {
    if (hint?.syntheticException !== undefined || synthetic === undefined) return hint ?? {};
    return { ...hint, syntheticException: synthetic };
  }

  function scopedTrace(scoped: ProbaraEvent): TraceContext {
    const given = scoped.contexts?.['trace'] as TraceContext | undefined;
    return given ?? scopes.traceContext(scopeNow());
  }

  const orgId = options.orgId === undefined ? dsn.orgId : String(options.orgId);

  const telemetry: TelemetryHost = {
    options,
    dataCollection: resolveDataCollection(options.dataCollection, sendDefaultPii),
    scopes,
    orgId,
    schedule,
    random,
    timestamp: () =>
      Math.round((options.now?.() ?? preciseNow()) * MICROSECONDS) / (MICROSECONDS * 1000),
    clean: (text) => wellFormed(scrub(text)),
    integrations: () => [...installed.keys()],
    traceInfo(traceId) {
      const replay = options.replay;
      const replayId = replay?.continuous() === true ? replay.replayId() : undefined;
      return {
        trace_id: traceId,
        public_key: dsn.key,
        ...(options.release === undefined ? {} : { release: options.release }),
        environment: options.environment ?? 'production',
        ...(orgId === undefined ? {} : { org_id: orgId }),
        ...(replayId === undefined ? {} : { replay_id: replayId }),
      };
    },
    dynamicSamplingContext(scope): DynamicSamplingContext {
      const span = scopes.activeSpan(scope);
      const ofSpan =
        span?.spanContext().traceFlags === 1 ? span.dynamicSamplingContext() : undefined;
      if (ofSpan !== undefined) return ofSpan;
      const { dsc, traceId } = scopes.propagationOf(scope);
      return dsc ?? telemetry.traceInfo(traceId);
    },
    send(items, trace) {
      const header = { ...envelopeHeader(), ...(trace === undefined ? {} : { trace }) };
      track(transport.send(header, items, { telemetry: true }));
    },
    track,
    record,
    isBusy: () => transport.isBusy(),
    whenFree(callback) {
      waitingForRoom.push(callback);
    },
    addDrain(drain) {
      drains.push(drain);
    },
  };

  const client: Client = {
    dsn,
    get scope() {
      return scopeNow();
    },
    get isolationScope() {
      return scopes.isolationOf(scopeNow());
    },
    globalScope: scopes.global,
    telemetry,
    updateScope: (change) => {
      scopes.update(change);
    },
    captureException(exception, given) {
      if (typeof exception === 'object' && exception !== null) {
        if (captured.has(exception)) return '';
        captured.add(exception);
      }
      const hint = stackOf(given, options.attachStacktrace === true ? new Error() : undefined);
      const mechanism = hint.mechanism ?? { type: 'generic', handled: true };
      let values;
      try {
        values = withStack(exceptionValues(exception, mechanism, linkedErrors), hint);
      } catch {
        values = [{ type: 'Error', value: 'Unreadable exception', mechanism }];
      }
      return process(
        { level: 'error', exception: { values } },
        { ...hint, originalException: exception, mechanism },
        scopeNow(),
      );
    },
    captureMessage(message, level = 'info', given) {
      const hint = stackOf(given, options.attachStacktrace === true ? new Error() : undefined);
      const frames = options.attachStacktrace === true ? callerFrames(hint.syntheticException) : [];
      const event: ProbaraEvent = { message, level };
      if (frames.length > 0) {
        event.exception = {
          values: [
            {
              value: message,
              stacktrace: { frames },
              mechanism: { type: 'generic', handled: true, synthetic: true },
            },
          ],
        };
      }
      return process(event, hint, scopeNow());
    },
    captureEvent(event, hint = {}) {
      return process(event, hint, scopeNow());
    },
    addBreadcrumb(breadcrumb, hint) {
      try {
        let crumb: Breadcrumb | null = { timestamp: now() / 1000, ...breadcrumb };
        if (options.beforeBreadcrumb !== undefined) crumb = options.beforeBreadcrumb(crumb, hint);
        const kept = crumb;
        if (kept === null || maxBreadcrumbs === 0) return;
        scopes.update((scope) => {
          scope.addBreadcrumb(kept, maxBreadcrumbs);
        });
      } catch {
        // A failing beforeBreadcrumb drops the breadcrumb.
      }
    },
    withScope(callback) {
      const forked = scopes.fork();
      return scopes.run(forked, () => callback(forked));
    },
    withIsolationScope(callback) {
      const forked = scopes.forkIsolation();
      return scopes.run(forked, () => callback(forked));
    },
    lastEventId: () => lastEventId,
    traceContext: () => scopes.traceContext(scopeNow()),
    startTrace(context) {
      scopes.setDefaultPropagation(context ?? newPropagationContext(random));
    },
    captureFeedback(input) {
      try {
        const context = feedbackContext(input, scrub);
        if (context === null) return '';
        const eventId = randomId();
        const scoped = scopes.applyTo(
          input.tags === undefined ? {} : { tags: input.tags },
          scopeNow(),
        );
        const user = opaqueUser(scoped.user);
        const payload: FeedbackPayload = {
          event_id: eventId,
          timestamp: now() / 1000,
          platform: feedbackPlatform(options.platform),
          ...(options.release === undefined ? {} : { release: options.release }),
          ...(options.environment === undefined ? {} : { environment: options.environment }),
          ...(user === undefined ? {} : { user }),
          ...(scoped.tags === undefined ? {} : { tags: scoped.tags }),
          contexts: { feedback: context, trace: scopedTrace(scoped) },
        };
        track(deliverFeedback(payload, input.withReplay === true, input.attachments ?? []));
        return eventId;
      } catch {
        record('internal_sdk_error', 'feedback');
        return '';
      }
    },
    offerReplay(eventId, replayId) {
      const replay = options.replay;
      if (replay === undefined || offering.has(eventId) || replay.continuous()) return;
      offering.add(eventId);
      track(
        offer(replay, eventId, replayId).finally(() => {
          offering.delete(eventId);
        }),
      );
    },
    sendReplaySegment(segment, sending = {}) {
      const work = sendSegment(segment, sending.persist === true);
      track(work);
      return work;
    },
    captureSession(session) {
      sendSessionItem('session', (attrs) => sessionPayload(session, attrs));
    },
    captureSessionAggregates(aggregates) {
      if (aggregates.length === 0) return;
      sendSessionItem('sessions', (attrs) => ({ aggregates, attrs }));
    },
    sendClientReport() {
      if (options.sendClientReports === false) return;
      for (const discardedEvents of discards.take()) {
        const item: EnvelopeItem = {
          header: { type: 'client_report' },
          payload: JSON.stringify({ timestamp: now() / 1000, discarded_events: discardedEvents }),
        };
        track(transport.send(envelopeHeader(), [item]));
      }
    },
    captureCheckIn(checkIn, monitorConfig) {
      const checkInId = checkInIdOf(checkIn) ?? randomId();
      try {
        const trace = scopedTrace(scopes.applyTo({}, scopeNow()));
        const payload = checkInPayload(
          checkIn,
          checkInId,
          {
            release: options.release,
            environment: options.environment,
            trace,
          },
          monitorConfig,
        );
        const known = telemetry.dynamicSamplingContext(scopeNow());
        const header = {
          ...envelopeHeader(),
          trace: known['trace_id'] === trace.trace_id ? known : telemetry.traceInfo(trace.trace_id),
        };
        track(
          transport.send(header, [
            { header: { type: 'check_in' }, payload: JSON.stringify(payload) },
          ]),
        );
      } catch {
        record('internal_sdk_error', 'monitor');
      }
      return checkInId;
    },
    withMonitor(monitorSlug, callback, monitorConfig) {
      return client.withIsolationScope((scope) => {
        if (monitorConfig?.isolateTrace === true) {
          scope
            .setContext('trace', null)
            .setActiveSpan(null)
            .setPropagationContext(newPropagationContext(random));
        }
        const checkInId = client.captureCheckIn(
          { monitorSlug, status: 'in_progress' },
          monitorConfig,
        );
        const started = now();
        const finish = (status: 'ok' | 'error'): void => {
          client.captureCheckIn({
            monitorSlug,
            status,
            checkInId,
            duration: (now() - started) / 1000,
          });
        };
        let result: ReturnType<typeof callback>;
        try {
          result = callback();
        } catch (error) {
          finish('error');
          throw error;
        }
        if (!isThenable(result)) {
          finish('ok');
          return result;
        }
        return result.then(
          (value) => {
            finish('ok');
            return value;
          },
          (error: unknown) => {
            finish('error');
            throw error;
          },
        ) as ReturnType<typeof callback>;
      });
    },
    retryQueued: () => transport.drain(),
    stopRetries() {
      transport.stop();
    },
    async flush() {
      for (;;) {
        for (const drain of drains) drain();
        if (pending.size === 0) return;
        await Promise.all([...pending]);
      }
    },
    addEventProcessor(processor) {
      processors.push(processor);
    },
    addIntegration(integration) {
      installed.delete(integration.name);
      installed.set(integration.name, integration);
      setUp(integration);
    },
    getIntegrationByName: (name) => installed.get(name),
  };

  function setUp(integration: Integration): void {
    try {
      integration.setup?.(client);
    } catch {
      log(`The integration ${integration.name} failed to set up`);
    }
  }

  for (const integration of installed.values()) setUp(integration);

  function sendSessionItem(
    type: 'session' | 'sessions',
    payload: (attrs: { release: string; environment?: string }) => Record<string, unknown>,
  ): void {
    const release = options.release;
    if (release === undefined || release === '') {
      log(`Dropped ${type}: no release`);
      return;
    }
    const attrs = {
      release,
      ...(options.environment === undefined ? {} : { environment: options.environment }),
    };
    track(
      transport.send(envelopeHeader(), [
        { header: { type }, payload: JSON.stringify(payload(attrs)) },
      ]),
    );
  }

  async function sendSegment(
    segment: ReplaySegment,
    persist: boolean,
  ): Promise<ReplaySegmentOutcome> {
    if (transport.isLimited('replay')) {
      record('ratelimit_backoff', 'replay');
      return 'failed';
    }
    const response = await transport.send(
      {
        replay_id: segment.replayId,
        ...envelopeHeader(segment.eventId),
      },
      [
        {
          header: {
            type: 'replay',
            content_type: 'application/gzip',
            segment_id: segment.segmentId,
            timestamp_start: segment.start,
            timestamp_end: segment.end,
          },
          payload: segment.payload,
        },
      ],
      { persist },
    );
    if (response === undefined || response.status < 200 || response.status >= 300) return 'failed';
    return replayAnswer(response.body) === 'stop' ? 'stop' : 'continue';
  }

  return client;
}
