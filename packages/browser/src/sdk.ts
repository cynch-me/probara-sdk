/**
 * The browser SDK: `init` once, then the window's uncaught errors and unhandled rejections are
 * sent as events, with the breadcrumbs of what led to them, and the page can capture its own. The
 * console, network and user events come from the page's shared capture, which Probara Vis uses
 * too, so a page running both records them once; the replay, when on, comes from the same capture.
 */
import {
  builtIn,
  createClient,
  openFeatureHook,
  createSessionTracker,
  resolveIntegrations,
  httpClientErrorEvent,
  injectedRelease,
  isTextContentType,
  MAX_ATTACHMENT_BYTES,
  BAGGAGE_HEADER,
  contextAttributes,
  getCurrentClient,
  matchesPropagationTarget,
  parseTraceHeader,
  responseExcerpt,
  setCurrentClient,
  telemetryOptions,
  traceHeaders,
  TRACE_HEADER,
  parseDsn,
  parseReplayLinkId,
  REPLAY_EVENT_HEADER,
  REPLAY_ID_HEADER,
  Scope,
  checkInIdOf,
  randomId,
  type ActiveSpan,
  type Attachment,
  type AttributeValue,
  type AttributeWithUnit,
  type Attributes,
  type Breadcrumb,
  type CheckIn,
  type Client,
  type EventHint,
  type EventProcessor,
  type Integration,
  type IntegrationsOption,
  type Level,
  type MonitorConfig,
  type Pattern,
  type ProbaraEvent,
  type ScopeData,
  type SdkInfo,
  type SessionTracker,
  type Span,
  type TelemetryOptions,
  type TraceData,
  type User,
} from '@probara/error-core';
import {
  attachSharedCapture,
  gzipNdjson,
  matchesUrl,
  propagateHeader,
  redactString,
  type CaptureRecord,
  type ConsoleLevel,
  type SharedCapture,
  type UrlPattern,
} from '@probara/vis-capture';
import { CONSOLE_LEVELS, DEBUG_PREFIX, breadcrumbOf, isRequest } from './breadcrumbs.js';
import { browserContexts, withPage, withTestRun } from './context.js';
import { instrumentBrowserApis, withoutWrapperFrames } from './instrument.js';
import type { FeedbackLocale } from './feedback-i18n.js';
import { loadFeedbackWidget } from './feedback-loader.js';
import type { FeedbackPosition, FeedbackUi } from './feedback-widget.js';
import { TELEMETRY_DATABASE, createOfflineStore } from './offline-store.js';
import { tellPage } from './page-listeners.js';
import { loadReplayModule } from './replay-loader.js';
import { replayLines } from './replay-payload.js';
import {
  REPLAY_LOOKBACK_MS,
  REPLAY_SEGMENT_INTERVAL_MS,
  createReplayUploader,
  type ReplayUploader,
} from './replay-uploader.js';
import { tabSession } from './session.js';
import {
  createBrowserTransport,
  type BrowserTransport,
  type TransportFactory,
} from './transport.js';
import { VERSION } from './version.js';

export {
  REPLAY_IDLE_MS,
  REPLAY_LOOKBACK_MS,
  REPLAY_MAX_DURATION_MS,
  REPLAY_SEGMENT_INTERVAL_MS,
} from './replay-uploader.js';

/** HTTP statuses never sent as events, whatever `httpErrors` says. */
export const NEVER_CAPTURED_STATUSES: readonly number[] = Object.freeze([400, 401, 404]);

/** The SDK name events carry. */
export const SDK_NAME = 'probara.javascript.browser';

/** The most error events sent a minute unless `maxEventsPerMinute` says otherwise. */
export const DEFAULT_MAX_EVENTS_PER_MINUTE = 10;

/**
 * The built-in parts of the SDK, listed in `sdk.integrations`; `defaultIntegrations: false` turns
 * them all off, and the `integrations` function can leave some out.
 */
export const DEFAULT_INTEGRATION_NAMES: readonly string[] = Object.freeze([
  'InboundFilters',
  'Dedupe',
  'LinkedErrors',
  'GlobalHandlers',
  'BrowserApiErrors',
  'Breadcrumbs',
  'HttpContext',
  'BrowserContext',
]);

/** The default integrations, as `integrations: (defaults) => …` receives them. */
export function getDefaultIntegrations(): Integration[] {
  return DEFAULT_INTEGRATION_NAMES.map(builtIn);
}

export type ReportType = 'crash' | 'deprecation' | 'intervention';

export interface BrowserOptions extends TelemetryOptions {
  /** `https://<key>@<host>/1`: the project's public ingest key and the Probara API. */
  dsn: string;
  /** Leaves the SDK off when false. */
  enabled?: boolean;
  /** Logs what the SDK does with events to the console, prefixed `[probara]`. */
  debug?: boolean;
  release?: string;
  /** The build of the release, such as `web` or a build number. */
  dist?: string;
  environment?: string;
  /** A URL of your app that forwards envelopes to Probara, so ad blockers do not drop them. */
  tunnel?: string;
  /** Sends envelopes your way: called once with the URL and headers to send them with. */
  transport?: TransportFactory;
  /** Sends the user's email and IP address given to `setUser`; off unless true. */
  sendDefaultPii?: boolean;
  /** How deep extra, contexts, user and breadcrumb data are kept: 3 unless given. */
  normalizeDepth?: number;
  /** Truncates messages, exception values, breadcrumb messages and request URLs to this length. */
  maxValueLength?: number;
  /** Adds the stack of the call to messages and to captured values that are not errors. */
  attachStacktrace?: boolean;
  /** Sends the counts of events the SDK dropped, and why: on unless false. */
  sendClientReports?: boolean;
  /**
   * Sends a release health session for each page load and history navigation, updated by its first
   * error and when it crashes: on unless false. Never sent without a release.
   */
  autoSessionTracking?: boolean;
  /**
   * Captures errors thrown in `setTimeout`, `setInterval`, `requestAnimationFrame` and event
   * listener callbacks with their own stack: on unless false.
   */
  browserApiErrors?: boolean;
  /** Sends console calls of `levels` (all unless given) as message events. Off unless given. */
  captureConsole?: { levels?: readonly ConsoleLevel[] };
  /** Sends the browser's reports of `types` (all unless given) as message events. Off unless given. */
  reportingObserver?: { types?: readonly ReportType[] };
  /** The share of error events sent, from 0 to 1; all of them unless given. */
  sampleRate?: number;
  /** Errors never sent, on top of `ResizeObserver loop`, `AbortError` and `Script error.`. */
  ignoreErrors?: readonly Pattern[];
  /** Only errors thrown from these files are sent, when given. */
  allowUrls?: readonly Pattern[];
  /** Errors thrown from these files are never sent, on top of browser extensions. */
  denyUrls?: readonly Pattern[];
  /** Changes an event before it is sent, or drops it with `null`. */
  beforeSend?: (event: ProbaraEvent, hint: EventHint) => ProbaraEvent | null;
  /** Changes a breadcrumb before it is kept, or drops it with `null`. */
  beforeBreadcrumb?: (breadcrumb: Breadcrumb, hint?: unknown) => Breadcrumb | null;
  /** How many breadcrumbs an event carries at most: 100 unless given. */
  maxBreadcrumbs?: number;
  initialScope?: ScopeData;
  /**
   * Records a rolling replay of the page. Off unless enabled. When the server asks for the replay of
   * an event, uploads its last minute, then keeps uploading the tab's replay every few seconds, also
   * after a reload, for up to an hour (`REPLAY_MAX_DURATION_MS`), until 15 minutes pass without
   * user activity (`REPLAY_IDLE_MS`) or the server stops it; the next events of the tab link to
   * it. While it records, every event carries `contexts.replay.replay_id`, and requests to
   * `propagationTargets` (the `httpErrors` targets unless given) carry the `probara-replay-id`
   * header, so a server error they cause, sent by `@probara/node`, shows this replay; a
   * cross-origin server must allow that header.
   */
  replay?: {
    enabled: boolean;
    propagationTargets?: readonly UrlPattern[];
    /**
     * The share of page loads, from 0 to 1, whose replay is uploaded from their first event on,
     * with the minute before it, without waiting for the server to ask. 0 unless given.
     */
    sessionSampleRate?: number;
    /**
     * The share of the other page loads, from 0 to 1, that record a replay for the server to ask
     * for when an event happens; the rest record none. 1 unless given.
     */
    onErrorSampleRate?: number;
  };
  /**
   * Sends failed requests to these URLs as events. HTTP 5xx are only breadcrumbs unless their URL
   * is one of `targets`; `statuses` are the statuses or ranges sent, 500–599 unless given; 400,
   * 401 and 404 are never sent.
   */
  httpErrors?: {
    targets: readonly UrlPattern[];
    statuses?: readonly (number | readonly [number, number])[];
    /**
     * Adds an excerpt of the response body to the event as `contexts.response.data`: JSON, XML and
     * text bodies only, redacted, at most 4096 characters (`data_truncated` when cut). Off unless
     * true. The page's own read of the response is never changed.
     */
    captureResponseBody?: boolean;
  };
  /**
   * The URLs whose requests carry the trace, in the `sentry-trace` and `baggage` headers, so that
   * the errors and spans they cause on a server link to the page's: strings match any part of the
   * full URL, ignoring case, and same-origin URLs also match by their path. Another origin must
   * allow both headers (`Access-Control-Allow-Headers`). The page's own origin unless given.
   */
  tracePropagationTargets?: readonly Pattern[];
  /**
   * The feedback widget: a launcher button, unless `autoInject` is false, that opens a form for a
   * name, an email and a message, sent as user feedback. Off unless enabled; its code loads only
   * when it is shown. `locale` is the browser language unless given. `enableScreenshot`, on unless
   * false, lets the visitor add a screenshot of the page, or an image of their own where the
   * browser cannot capture the page; it is sent as an attachment of the feedback.
   */
  feedback?: {
    enabled: boolean;
    autoInject?: boolean;
    position?: FeedbackPosition;
    locale?: FeedbackLocale;
    enableScreenshot?: boolean;
  };
  /**
   * Integrations added to the defaults, or a function of the defaults that returns the list to
   * run: `(defaults) => defaults.filter((i) => i.name !== 'Breadcrumbs')`.
   */
  integrations?: IntegrationsOption;
  /** `false` runs none of the built-in integrations, only those of `integrations`. */
  defaultIntegrations?: false;
  /** The most error events sent a minute; the others are dropped and counted. 10 unless given. */
  maxEventsPerMinute?: number;
  /**
   * For a framework SDK built on this one, such as `@probara/angular`: the SDK name and version
   * events report, and its packages, listed before this one.
   */
  sdk?: SdkInfo;
}

/** The SDK events report: `sdk` when a framework SDK gives one, listing this package last. */
function sdkOf(sdk: SdkInfo | undefined): SdkInfo {
  const own = { name: 'npm:@probara/browser', version: VERSION };
  if (sdk === undefined) return { name: SDK_NAME, version: VERSION, packages: [own] };
  return { name: sdk.name, version: sdk.version, packages: [...(sdk.packages ?? []), own] };
}

/** What `captureFeedback` sends: the message, and who gave it and what it answers when known. */
export interface BrowserFeedback {
  message: string;
  name?: string;
  email?: string;
  /** The id of the error event the feedback answers. */
  associatedEventId?: string;
  /** The page, redacted, unless given. */
  url?: string;
  tags?: Record<string, string>;
  /** Files sent with the feedback, such as a screenshot; those over the size caps are left out. */
  attachments?: readonly Attachment[];
}

/** Reads a header a request already has. */
export type CurrentHeaders = (name: string) => string | undefined;

interface Active {
  client: Client;
  /** The trace headers to append to a request to `url`; none when it is not a target. */
  headersFor(url: string, current: CurrentHeaders): TraceData;
  uploader: ReplayUploader | undefined;
  feedback: { position: FeedbackPosition; locale?: FeedbackLocale; screenshot: boolean };
  launcher?: FeedbackUi;
  form?: FeedbackUi;
  capture: SharedCapture | undefined;
  replayLoad: Promise<void>;
  attachStacktrace: boolean;
  stop(): void;
}

let active: Active | undefined;

function statusMatches(
  status: number,
  statuses: readonly (number | readonly [number, number])[],
): boolean {
  if (NEVER_CAPTURED_STATUSES.includes(status)) return false;
  return statuses.some((rule) =>
    typeof rule === 'number' ? rule === status : status >= rule[0] && status <= rule[1],
  );
}

function canCompress(): boolean {
  return typeof CompressionStream === 'function' && typeof MutationObserver === 'function';
}

function debugLog(message: string): void {
  console.warn(`${DEBUG_PREFIX} ${message}`);
}

function reportDetails(report: { type: string; body?: Record<string, unknown> | null }): string {
  const body = report.body;
  if (body === undefined || body === null) return 'No details available';
  if (report.type === 'crash') {
    const parts = [body['crashId'], body['reason']].filter(
      (part): part is string => typeof part === 'string' && part !== '',
    );
    return parts.length === 0 ? 'No details available' : parts.join(' ');
  }
  return typeof body['message'] === 'string' ? body['message'] : 'No details available';
}

function plainBody(body: unknown): Record<string, unknown> | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const out: Record<string, unknown> = {};
  for (const key in body) out[key] = (body as Record<string, unknown>)[key];
  return out;
}

interface Report {
  type: string;
  url: string;
  body?: Record<string, unknown> | null;
}

type ReportingObserverClass = new (
  handler: (reports: Report[]) => void,
  options: { buffered: boolean; types: readonly ReportType[] },
) => { observe(): void; disconnect(): void };

function observeReports(client: Client, types: readonly ReportType[]): () => void {
  const Observer = (window as unknown as { ReportingObserver?: ReportingObserverClass })
    .ReportingObserver;
  if (typeof Observer !== 'function') return () => undefined;
  const observer = new Observer(
    (reports) => {
      for (const report of reports) {
        client.withScope((scope) => {
          scope.setExtra('url', report.url);
          const body = plainBody(report.body);
          if (body !== undefined) scope.setExtra('body', body);
          client.captureMessage(`ReportingObserver [${report.type}]: ${reportDetails(report)}`);
        });
      }
    },
    { buffered: true, types },
  );
  observer.observe();
  return () => {
    observer.disconnect();
  };
}

/**
 * Starts error monitoring on this page. A second call replaces the first. A DSN that cannot be read
 * leaves the SDK off; nothing here throws into the page.
 */
type ReplayMode = 'off' | 'session' | 'error';

/** How a page load records its replay; a continuing replay keeps recording. */
function replayModeOf(replay: BrowserOptions['replay'], continuing: boolean): ReplayMode {
  if (replay?.enabled !== true) return 'off';
  if (Math.random() < (replay.sessionSampleRate ?? 0)) return 'session';
  if (continuing || Math.random() < (replay.onErrorSampleRate ?? 1)) return 'error';
  return 'off';
}

/** Whether requests to the absolute `url` carry the trace: the page's origin, or `targets`. */
function carriesTrace(url: string, targets: readonly Pattern[] | undefined): boolean {
  let path: string | undefined;
  try {
    const { origin, pathname } = new URL(url);
    if (origin === location.origin && origin !== 'null') path = pathname;
  } catch {
    path = undefined;
  }
  if (targets === undefined) return path !== undefined;
  return (
    matchesPropagationTarget(url, targets) ||
    (path !== undefined && matchesPropagationTarget(path, targets))
  );
}

export function init(options: BrowserOptions): void {
  void close();
  const log = options.debug === true ? debugLog : undefined;
  if (options.enabled === false) {
    log?.('The SDK is off: enabled is false.');
    return;
  }
  const dsn = parseDsn(options.dsn);
  if (dsn === null) {
    log?.('The SDK is off: the DSN cannot be read.');
    return;
  }
  const integrations = resolveIntegrations(getDefaultIntegrations(), options);
  const on = (name: string): boolean =>
    integrations.some((integration) => integration.name === name);
  const session = tabSession();
  const contexts = {
    ...(on('BrowserContext') ? browserContexts() : {}),
    session: { id: session.id },
  };
  const withContext = (event: ProbaraEvent): ProbaraEvent =>
    on('HttpContext')
      ? withPage(event, contexts)
      : { ...event, contexts: { ...contexts, ...event.contexts } };
  const url = options.tunnel ?? dsn.endpoint;
  const release = options.release ?? injectedRelease();
  const custom = options.transport?.({ url, headers: {} });
  const transport: BrowserTransport | undefined =
    custom === undefined ? createBrowserTransport(url) : undefined;
  const sender = custom ?? transport;
  if (sender === undefined) return;
  let capture: SharedCapture | undefined;
  let sessions: SessionTracker | undefined;
  const replayMode = replayModeOf(options.replay, session.continuous() !== undefined);
  const replayOn = replayMode !== 'off';
  let recording = false;
  let replayStarting = false;
  let uploader: ReplayUploader | undefined;
  /** The replay id events and requests carry: a reload continuing a replay links before rrweb loads. */
  const linkedReplayId = (): string | undefined =>
    recording || (replayStarting && uploader?.continuous() === true)
      ? session.replayId()
      : undefined;
  const client = createClient({
    dsn: options.dsn,
    platform: 'browser',
    sdk: sdkOf(options.sdk),
    send: (body) => sender.send(body),
    scrub: redactString,
    enrich: (event) => withoutWrapperFrames(withTestRun(withContext(event))),
    integrations,
    maxEventsPerMinute: options.maxEventsPerMinute ?? DEFAULT_MAX_EVENTS_PER_MINUTE,
    onCaptured: (event) => {
      sessions?.captured(event);
    },
    store: createOfflineStore(),
    telemetryStore: createOfflineStore({ database: TELEMETRY_DATABASE }),
    segmentAttributes: () => contextAttributes(contexts),
    location: () => globalThis.location,
    ...telemetryOptions(options),
    isOnline: () => navigator.onLine,
    ...(log === undefined ? {} : { log }),
    ...(options.tunnel === undefined ? {} : { tunnel: options.tunnel }),
    ...(release === undefined ? {} : { release }),
    ...(options.dist === undefined ? {} : { dist: options.dist }),
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    ...(options.sampleRate === undefined ? {} : { sampleRate: options.sampleRate }),
    ...(options.ignoreErrors === undefined ? {} : { ignoreErrors: options.ignoreErrors }),
    ...(options.allowUrls === undefined ? {} : { allowUrls: options.allowUrls }),
    ...(options.denyUrls === undefined ? {} : { denyUrls: options.denyUrls }),
    ...(options.beforeSend === undefined ? {} : { beforeSend: options.beforeSend }),
    ...(options.beforeBreadcrumb === undefined
      ? {}
      : { beforeBreadcrumb: options.beforeBreadcrumb }),
    ...(options.maxBreadcrumbs === undefined ? {} : { maxBreadcrumbs: options.maxBreadcrumbs }),
    ...(options.initialScope === undefined ? {} : { initialScope: options.initialScope }),
    ...(options.sendDefaultPii === undefined ? {} : { sendDefaultPii: options.sendDefaultPii }),
    ...(options.normalizeDepth === undefined ? {} : { normalizeDepth: options.normalizeDepth }),
    ...(options.maxValueLength === undefined ? {} : { maxValueLength: options.maxValueLength }),
    ...(options.attachStacktrace === undefined
      ? {}
      : { attachStacktrace: options.attachStacktrace }),
    ...(options.sendClientReports === undefined
      ? {}
      : { sendClientReports: options.sendClientReports }),
    ...(replayOn
      ? {
          replay: {
            replayId: linkedReplayId,
            continuous: () => uploader?.continuous() === true,
            eager: () => replayMode === 'session',
            begin: (eventId: string) => {
              if (recording) uploader?.begin(eventId);
            },
            take: async () => {
              const held = capture?.snapshot({ lookbackMs: REPLAY_LOOKBACK_MS }) ?? null;
              return held === null ? null : gzipNdjson(replayLines(held));
            },
          },
        }
      : {}),
  });
  if (client === null) {
    transport?.close();
    return;
  }
  setCurrentClient(client);
  if (replayOn) {
    uploader = createReplayUploader({
      session,
      capture: () => capture,
      send: (segment, persist) => client.sendReplaySegment(segment, { persist }),
      now: () => Date.now(),
    });
    uploader.resume();
  }
  if (options.autoSessionTracking !== false) {
    sessions = createSessionTracker({
      send: (session) => {
        client.captureSession(session);
      },
      now: () => Date.now(),
      did: () => {
        const user = client.scope.getUser();
        return user?.id ?? user?.username;
      },
    });
  }
  const ignoredUrls = [dsn.endpoint.slice(0, dsn.endpoint.indexOf('?'))];
  if (options.tunnel !== undefined) ignoredUrls.push(options.tunnel);
  const consoleLevels = options.captureConsole?.levels;

  let previousUrl = '';
  try {
    previousUrl = redactString(location.href);
  } catch {
    previousUrl = '';
  }
  const onConsole = (record: CaptureRecord): void => {
    if (record.stream !== 'console' || options.captureConsole === undefined) return;
    const { level, args } = record.entry;
    if (consoleLevels !== undefined && !consoleLevels.includes(level)) return;
    if (breadcrumbOf(record, previousUrl) === null) return;
    client.captureEvent({
      message: args.join(' '),
      level: CONSOLE_LEVELS[level],
      logger: 'console',
      extra: { arguments: [...args] },
    });
  };
  const breadcrumbs = on('Breadcrumbs');
  const onRecord = (record: CaptureRecord): void => {
    const crumb = breadcrumbOf(record, previousUrl);
    if (record.stream === 'events' && record.entry.type === 'navigation') {
      if (record.entry.url !== previousUrl) {
        sessions?.start();
        const tracing: unknown[] = [];
        tellPage(client, (listener) => {
          if (listener.navigated?.() === true) tracing.push(listener);
        });
        if (tracing.length === 0) client.startTrace();
      }
      previousUrl = record.entry.url;
    }
    if (crumb !== null && breadcrumbs) client.addBreadcrumb(crumb);
    uploader?.record(record);
    onConsole(record);
    const rules = options.httpErrors;
    if (rules === undefined || !isRequest(record)) return;
    const { status, url: requestUrl, method } = record.entry;
    if (parseReplayLinkId(record.entry.responseHeaders[REPLAY_EVENT_HEADER]) !== undefined) return;
    if (status === null || !statusMatches(status, rules.statuses ?? [[500, 599]])) return;
    if (!matchesUrl(requestUrl, rules.targets)) return;
    const body = record.entry.responseBody;
    const text =
      rules.captureResponseBody === true &&
      isTextContentType(record.entry.responseHeaders['content-type'])
        ? (body?.text ?? null)
        : null;
    const trace = record.entry.requestHeaders[TRACE_HEADER];
    captureHttpError({
      url: requestUrl,
      method,
      status,
      ...(text === null ? {} : { responseBody: text, responseTruncated: body?.truncated === true }),
      ...(trace === undefined ? {} : { trace }),
    });
  };

  try {
    capture = attachSharedCapture({
      ignoreUrls: ignoredUrls,
      retention: 'errors',
      failedResponseBodies: options.httpErrors?.captureResponseBody === true,
    });
    capture.subscribe(onRecord);
  } catch {
    capture = undefined;
  }

  let replayLoad: Promise<void> = Promise.resolve();
  if (replayOn && capture !== undefined && canCompress()) {
    const target = capture;
    replayStarting = true;
    replayLoad = loadReplayModule()
      .then((module) => {
        target.startReplay(module);
        recording = true;
      })
      .catch(() => undefined);
  }
  const propagationTargets =
    options.replay?.propagationTargets ?? options.httpErrors?.targets ?? [];
  const stopPropagation =
    replayOn && propagationTargets.length > 0
      ? propagateHeader({
          header: REPLAY_ID_HEADER,
          value: linkedReplayId,
          targets: propagationTargets,
          ignoreUrls: ignoredUrls,
          responseHeader: REPLAY_EVENT_HEADER,
          onResponseHeader: (value) => {
            const eventId = parseReplayLinkId(value);
            if (eventId !== undefined && active?.client === client) {
              client.offerReplay(eventId, session.replayId());
            }
          },
        })
      : () => undefined;

  const headersFor = (url: string, currentHeader: CurrentHeaders, span?: ActiveSpan): TraceData =>
    matchesUrl(url, ignoredUrls) || !carriesTrace(url, options.tracePropagationTargets)
      ? {}
      : traceHeaders(
          client,
          {
            sentryTrace: currentHeader(TRACE_HEADER),
            baggage: currentHeader(BAGGAGE_HEADER),
          },
          span,
        );
  const stopTracePropagation = propagateHeader({
    headers(url, currentHeader, request) {
      let span: Span | undefined;
      tellPage(client, (listener) => {
        span ??= listener.requestStarted?.(request);
      });
      return { ...headersFor(url, currentHeader, span as ActiveSpan | undefined) };
    },
    onEnd(request, end) {
      tellPage(client, (listener) => listener.requestEnded?.(request, end));
    },
    ignoreUrls: ignoredUrls,
  });

  const onError = (event: Event): void => {
    if (!(event instanceof ErrorEvent) || typeof event.message !== 'string') return;
    const mechanism = { type: 'onerror', handled: false };
    const thrown: unknown = event.error;
    if (thrown !== undefined && thrown !== null) {
      client.captureException(thrown, { mechanism });
      return;
    }
    const frame =
      event.filename === ''
        ? undefined
        : {
            frames: [
              { filename: event.filename, function: '?', lineno: event.lineno, colno: event.colno },
            ],
          };
    client.captureEvent(
      {
        level: 'error',
        exception: {
          values: [
            {
              type: 'Error',
              value: event.message,
              mechanism: { ...mechanism, synthetic: true },
              ...(frame === undefined ? {} : { stacktrace: frame }),
            },
          ],
        },
      },
      { originalException: event, mechanism },
    );
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    client.captureException(event.reason, {
      mechanism: { type: 'onunhandledrejection', handled: false },
    });
  };
  const onOnline = (): void => {
    void client.retryQueued();
  };
  const onVisibility = (): void => {
    if (document.visibilityState !== 'hidden') return;
    tellPage(client, (listener) => listener.hidden?.(false));
    void client.flush();
    client.sendClientReport();
    uploader?.upload(true);
  };
  const onPageHide = (): void => {
    tellPage(client, (listener) => listener.hidden?.(true));
    void client.flush();
    uploader?.upload(true);
  };
  const segments = uploader;
  const segmentTimer =
    segments === undefined
      ? undefined
      : setInterval(() => {
          segments.upload(false);
        }, REPLAY_SEGMENT_INTERVAL_MS);
  const globalHandlers = on('GlobalHandlers');
  if (globalHandlers) {
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
  }
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);
  instrumentBrowserApis(
    options.browserApiErrors === false || !on('BrowserApiErrors')
      ? undefined
      : (error, mechanism) => {
          if (active?.client === client) client.captureException(error, { mechanism });
        },
  );
  const stopReports =
    options.reportingObserver === undefined
      ? () => undefined
      : observeReports(
          client,
          options.reportingObserver.types ?? ['crash', 'deprecation', 'intervention'],
        );
  sessions?.start();
  tellPage(client, (listener) => {
    listener.start();
  });
  void client.retryQueued();
  log?.(
    `Initialized ${SDK_NAME} ${VERSION} with integrations: ${integrations.map((integration) => integration.name).join(', ') || 'none'}`,
  );

  const current: Active = {
    client,
    headersFor,
    uploader,
    feedback: {
      position: options.feedback?.position ?? 'bottom-right',
      screenshot: options.feedback?.enableScreenshot !== false,
      ...(options.feedback?.locale === undefined ? {} : { locale: options.feedback.locale }),
    },
    capture,
    replayLoad,
    attachStacktrace: options.attachStacktrace === true,
    stop() {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      if (segmentTimer !== undefined) clearInterval(segmentTimer);
      instrumentBrowserApis(undefined);
      stopReports();
      stopPropagation();
      stopTracePropagation();
      tellPage(client, (listener) => listener.stop?.());
      if (getCurrentClient() === client) setCurrentClient(undefined);
      current.launcher?.remove();
      current.form?.remove();
      client.stopRetries();
      capture?.release();
      transport?.close();
    },
  };
  active = current;
  if (options.feedback?.enabled === true && options.feedback.autoInject !== false) {
    void loadFeedbackWidget()
      .then((widget) => {
        if (active !== current) return;
        current.launcher = widget.mountLauncher(document, {
          ...current.feedback,
          onOpen: () => {
            openFeedback();
          },
        });
      })
      .catch(() => undefined);
  }
}

function pageUrl(): string | undefined {
  try {
    return redactString(location.href);
  } catch {
    return undefined;
  }
}

function sendFeedback(
  current: Active,
  feedback: BrowserFeedback,
  source: 'api' | 'widget' | 'crash_report_dialog',
): string {
  const { message, name, email, associatedEventId, tags, attachments } = feedback;
  const url = feedback.url ?? pageUrl();
  return current.client.captureFeedback({
    message,
    source,
    withReplay: true,
    ...(name === undefined ? {} : { name }),
    ...(email === undefined ? {} : { email }),
    ...(associatedEventId === undefined ? {} : { associatedEventId }),
    ...(url === undefined ? {} : { url }),
    ...(tags === undefined ? {} : { tags }),
    ...(attachments === undefined ? {} : { attachments }),
  });
}

/**
 * Sends user feedback with the page, the scope's tags and opaque user, and the last minute of the
 * replay when the replay is on. Never counted as an error event. Returns its id, empty for an empty
 * message or while the SDK is off.
 */
export function captureFeedback(feedback: BrowserFeedback): string {
  const current = active;
  return current === undefined ? '' : sendFeedback(current, feedback, 'api');
}

function showForm(kind: 'feedback' | 'crash', locale?: FeedbackLocale, eventId?: string): void {
  const current = active;
  if (current === undefined) return;
  void loadFeedbackWidget()
    .then((widget) => {
      if (active !== current) return;
      current.form?.remove();
      const form = widget.openForm(document, {
        kind,
        position: current.feedback.position,
        ...(locale === undefined ? {} : { locale }),
        ...(kind === 'feedback' && current.feedback.screenshot
          ? { screenshot: { maxBytes: MAX_ATTACHMENT_BYTES } }
          : {}),
        onSubmit: ({ message, name, email, screenshot }) =>
          sendFeedback(
            current,
            {
              message,
              ...(name.trim() === '' ? {} : { name }),
              ...(email.trim() === '' ? {} : { email }),
              ...(eventId === undefined ? {} : { associatedEventId: eventId }),
              ...(screenshot === undefined ? {} : { attachments: [screenshot] }),
            },
            kind === 'crash' ? 'crash_report_dialog' : 'widget',
          ),
        onClose: () => {
          if (current.form === form) delete current.form;
        },
      });
      current.form = form;
    })
    .catch(() => undefined);
}

/** Opens the feedback form, whether or not the launcher is shown; nothing while the SDK is off. */
export function openFeedback(): void {
  showForm('feedback', active?.feedback.locale);
}

/** Opens the feedback form when `element` is clicked; returns what stops it. */
export function attachFeedbackTo(element: Element): () => void {
  const open = (): void => {
    openFeedback();
  };
  element.addEventListener('click', open);
  return () => {
    element.removeEventListener('click', open);
  };
}

/**
 * The crash-report dialog: asks the visitor what happened after the error `eventId` (the last
 * event captured unless given), and sends the answer as feedback linked to it.
 */
export function showReportDialog(
  options: { eventId?: string; locale?: FeedbackLocale } = {},
): void {
  const eventId = options.eventId ?? lastEventId();
  if (eventId === undefined || eventId === '') return;
  showForm('crash', options.locale ?? active?.feedback.locale, eventId);
}

/** Sends what was captured so far, then stops monitoring and puts the page back. */
export async function close(): Promise<void> {
  const current = active;
  if (current === undefined) return;
  active = undefined;
  current.client.sendClientReport();
  current.stop();
  await current.client.flush().catch(() => undefined);
}

/** Resolves once everything captured so far was sent or dropped. */
export async function flush(): Promise<void> {
  const current = active;
  if (current === undefined) return;
  await current.replayLoad;
  await current.client.flush();
  await current.uploader?.idle();
  await current.client.flush();
}

/** A failed HTTP request, as `captureHttpError` reads it. */
export interface HttpErrorRequest {
  url: string;
  method: string;
  status: number;
  /** The response body, sent as a redacted excerpt; give it only when it should be sent. */
  responseBody?: string;
  /** The body was already cut before it was given. */
  responseTruncated?: boolean;
  /** The `sentry-trace` header the request was sent with. */
  trace?: string;
}

/**
 * Sends a failed HTTP request as an unhandled event titled `<METHOD> <path> → <status>` and
 * grouped by them, its URL redacted: what a framework's HTTP client reports (`mechanism` names
 * it). Never for 400, 401 or 404; returns the event id, empty when nothing was sent.
 */
export function captureHttpError(request: HttpErrorRequest, mechanism = 'http.client'): string {
  const client = active?.client;
  if (client === undefined || NEVER_CAPTURED_STATUSES.includes(request.status)) return '';
  let url: string;
  try {
    url = redactString(request.url);
  } catch {
    url = '';
  }
  const response =
    request.responseBody === undefined
      ? undefined
      : responseExcerpt(request.responseBody, redactString, request.responseTruncated === true);
  const trace = parseTraceHeader(request.trace);
  return client.captureEvent(
    httpClientErrorEvent(
      {
        url,
        method: request.method,
        status: request.status,
        ...(response === undefined ? {} : { response }),
        ...(trace === undefined ? {} : { trace }),
      },
      mechanism,
    ),
    { mechanism: { type: mechanism, handled: false } },
  );
}

/**
 * The trace headers to append to a request to `url` (absolute) that has the headers `current`
 * reads: for a framework's HTTP client that sets them itself, such as `@probara/angular`. None when
 * `url` is not one of `tracePropagationTargets`, the request already carries a trace, or the SDK
 * is off.
 */
export function traceHeadersFor(url: string, current: CurrentHeaders = () => undefined): TraceData {
  return active?.headersFor(url, current) ?? {};
}

/** Sends `exception` as a handled error; returns its event id, empty while the SDK is off. */
export function captureException(exception: unknown, hint?: EventHint): string {
  const current = active;
  if (current === undefined) return '';
  return current.client.captureException(
    exception,
    current.attachStacktrace ? { syntheticException: new Error(), ...hint } : hint,
  );
}

/** Sends `message` at `level` (`info` unless given); returns its event id. */
export function captureMessage(message: string, level?: Level): string {
  const current = active;
  if (current === undefined) return '';
  return current.client.captureMessage(
    message,
    level,
    current.attachStacktrace ? { syntheticException: new Error(message) } : {},
  );
}

/**
 * Sends a cron monitoring check-in, creating or updating the monitor when `monitorConfig` is
 * given; returns its `check_in_id`, to close an `in_progress` check-in with. The release and
 * environment are those of `init`.
 */
export function captureCheckIn(checkIn: CheckIn, monitorConfig?: MonitorConfig): string {
  const current = active;
  if (current === undefined) return checkInIdOf(checkIn) ?? randomId();
  return current.client.captureCheckIn(checkIn, monitorConfig);
}

/**
 * Runs `callback` as a run of the cron monitor `monitorSlug`: an `in_progress` check-in, then
 * `ok` or `error` with its duration once it returns, or once the promise it returns settles.
 * Returns what `callback` returns and rethrows what it throws.
 */
export function withMonitor<T>(
  monitorSlug: string,
  callback: () => T,
  monitorConfig?: MonitorConfig,
): T {
  const current = active;
  if (current === undefined) return callback();
  return current.client.withMonitor(monitorSlug, callback, monitorConfig);
}

/**
 * Records that the feature flag `name` evaluated to `result`: the next events of the current scope
 * list the last 100 flags evaluated in `contexts.flags`.
 */
export function addFeatureFlag(name: string, result: boolean): void {
  active?.client.updateScope((scope) => {
    scope.addFeatureFlag(name, result);
  });
}

/** An OpenFeature hook that records each boolean flag evaluated with `addFeatureFlag`. */
export function createOpenFeatureHook(): ReturnType<typeof openFeatureHook> {
  return openFeatureHook(addFeatureFlag);
}

/** Runs `processor` on every next event, after the integrations and before the scope's processors. */
export function addEventProcessor(processor: EventProcessor): void {
  active?.client.addEventProcessor(processor);
}

/** Sets up `integration` and runs it on the next events. */
export function addIntegration(integration: Integration): void {
  active?.client.addIntegration(integration);
}

/** Sends an event as given, with the scope added; returns its event id. */
export function captureEvent(event: ProbaraEvent, hint?: EventHint): string {
  return active?.client.captureEvent(event, hint) ?? '';
}

/** Sets the user of the next events, or clears it with `null`: only `id`, `username`, `segment`. */
export function setUser(user: User | null): void {
  active?.client.updateScope((scope) => {
    scope.setUser(user);
  });
}

/** Sends `attachment` with every later event of the current scope. */
export function addAttachment(attachment: Attachment): void {
  active?.client.updateScope((scope) => {
    scope.addAttachment(attachment);
  });
}

export function setTag(key: string, value: string | number | boolean): void {
  active?.client.updateScope((scope) => {
    scope.setTag(key, value);
  });
}

export function setTags(tags: Record<string, string | number | boolean>): void {
  active?.client.updateScope((scope) => {
    scope.setTags(tags);
  });
}

/** Sets a named context of the next events, or removes it with `null`. */
export function setContext(name: string, context: Record<string, unknown> | null): void {
  active?.client.updateScope((scope) => {
    scope.setContext(name, context);
  });
}

export function setExtra(key: string, value: unknown): void {
  active?.client.updateScope((scope) => {
    scope.setExtra(key, value);
  });
}

export function setExtras(extras: Record<string, unknown>): void {
  active?.client.updateScope((scope) => {
    scope.setExtras(extras);
  });
}

/** Every next event gets this level. */
export function setLevel(level: Level): void {
  active?.client.updateScope((scope) => {
    scope.setLevel(level);
  });
}

/** Groups the next events by these parts; `{{ default }}` stands for the usual grouping. */
export function setFingerprint(fingerprint: string[]): void {
  active?.client.updateScope((scope) => {
    scope.setFingerprint(fingerprint);
  });
}

/** The id of the last event captured; `undefined` before any, or while the SDK is off. */
export function lastEventId(): string | undefined {
  return active?.client.lastEventId();
}

/** Sends `value` with every next span, log and metric. */
export function setAttribute(
  key: string,
  value: AttributeValue | AttributeWithUnit | undefined,
): void {
  active?.client.isolationScope.setAttribute(key, value);
}

export function setAttributes(attributes: Attributes): void {
  active?.client.isolationScope.setAttributes(attributes);
}

/** The scope under every other: what it holds goes with everything captured. */
export function getGlobalScope(): Scope {
  return active?.client.globalScope ?? new Scope();
}

/** The scope the next events get: the one `withScope` runs with, or the page's. */
export function getCurrentScope(): Scope {
  return active?.client.scope ?? new Scope();
}

/** The scope of the whole page, which every event gets. */
export function getIsolationScope(): Scope {
  return active?.client.isolationScope ?? new Scope();
}

export function addBreadcrumb(breadcrumb: Breadcrumb): void {
  active?.client.addBreadcrumb(breadcrumb);
}

/** Runs `callback` with a copy of the scope, which the events it captures get. */
export function withScope<T>(callback: (scope: Scope) => T): T {
  return active === undefined ? callback(new Scope()) : active.client.withScope(callback);
}
