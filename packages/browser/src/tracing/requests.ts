/** The spans of the `fetch` and XHR requests of the page. */
import {
  setHttpStatus,
  startInactiveSpan,
  type Attributes,
  type Client,
  type Span,
} from '@probara/error-core';
import type { PageListener, PageRequest, PageRequestEnd } from '../page-listeners.js';
import {
  attempt,
  epochSeconds,
  hostOf,
  isRecorded,
  observeEntries,
  urlAttributes,
} from './timing.js';

export interface RequestTracingOptions {
  /** Records `fetch` requests: on unless false. */
  traceFetch?: boolean;
  /** Records `XMLHttpRequest` requests: on unless false. */
  traceXHR?: boolean;
  /** Adds the phases the browser measured of each request: on unless false. */
  enableHTTPTimings?: boolean;
  /** Which requests get a span, by their absolute URL. Their trace headers are apart. */
  shouldCreateSpanForRequest?: (url: string) => boolean;
  /** Called with the span of a request as it starts. */
  onRequestSpanStart?: (span: Span, request: { url: string; method: string }) => void;
  /** Called with the span of a request as it ends; `status` is `null` when it failed. */
  onRequestSpanEnd?: (span: Span, end: { status: number | null; error: string | null }) => void;
}

/** How long a finished request waits for what the browser measured of it. */
const TIMING_WAIT_MS = 300;
/** The clocks of the page and of its entries may differ by this much. */
const CLOCK_SLACK_MS = 1;

interface Running {
  span: Span;
  /** On the clock of the performance entries. */
  startedAt: number;
}

interface Waiting extends Running {
  request: PageRequest;
  endTime: number;
  cancel: () => void;
}

/** `h2` as HTTP version 2, as the server's spans name it. */
function protocolAttributes(protocol: string): Attributes {
  if (protocol === '') return {};
  const version = /^(?:http\/|h)([\d.]+)/.exec(protocol)?.[1];
  return version === undefined
    ? { 'network.protocol.name': protocol }
    : { 'network.protocol.name': 'http', 'network.protocol.version': version };
}

function timingAttributes(client: Client, entry: PerformanceResourceTiming): Attributes {
  const at = (ms: number): number | undefined => (ms > 0 ? epochSeconds(client, ms) : undefined);
  return {
    'http.request.redirect_start': at(entry.redirectStart),
    'http.request.redirect_end': at(entry.redirectEnd),
    'http.request.worker_start': at(entry.workerStart),
    'http.request.fetch_start': at(entry.fetchStart),
    'http.request.domain_lookup_start': at(entry.domainLookupStart),
    'http.request.domain_lookup_end': at(entry.domainLookupEnd),
    'http.request.connect_start': at(entry.connectStart),
    'http.request.secure_connection_start': at(entry.secureConnectionStart),
    'http.request.connection_end': at(entry.connectEnd),
    'http.request.request_start': at(entry.requestStart),
    'http.request.response_start': at(entry.responseStart),
    'http.request.response_end': at(entry.responseEnd),
    'http.request.time_to_first_byte':
      entry.responseStart > 0 ? entry.responseStart / 1000 : undefined,
    ...protocolAttributes(entry.nextHopProtocol),
  };
}

export interface RequestTracing extends Required<
  Pick<PageListener, 'requestStarted' | 'requestEnded'>
> {
  start(): void;
  /** Ends the spans of the requests that ended, without waiting any longer. */
  settle(): void;
  stop: () => void;
}

export function traceRequests(client: Client, options: RequestTracingOptions): RequestTracing {
  const running = new WeakMap<PageRequest, Running>();
  const waiting = new Set<Waiting>();
  let stopObserving = (): void => undefined;

  function finish(ended: Waiting, entry?: PerformanceResourceTiming): void {
    if (!waiting.delete(ended)) return;
    ended.cancel();
    if (entry !== undefined) ended.span.setAttributes(timingAttributes(client, entry));
    ended.span.end(ended.endTime);
  }

  function onEntries(entries: PerformanceResourceTiming[]): void {
    for (const entry of entries) {
      for (const ended of waiting) {
        const { kind, url } = ended.request;
        if (
          entry.initiatorType !== (kind === 'fetch' ? 'fetch' : 'xmlhttprequest') ||
          entry.name !== url.split('#')[0] ||
          entry.startTime < ended.startedAt - CLOCK_SLACK_MS
        ) {
          continue;
        }
        finish(ended, entry);
        break;
      }
    }
  }

  return {
    start() {
      if (options.enableHTTPTimings === false) return;
      stopObserving = observeEntries('resource', onEntries).stop;
    },
    requestStarted(request) {
      const { kind, method, url } = request;
      if ((kind === 'fetch' ? options.traceFetch : options.traceXHR) === false) return undefined;
      if (attempt(() => options.shouldCreateSpanForRequest?.(url)) === false) return undefined;
      const host = hostOf(url);
      const span = startInactiveSpan({
        name: `${method} ${host ?? ''}`.trim(),
        op: 'http.client',
        attributes: {
          'sentry.origin': 'auto.http.browser',
          'sentry.kind': 'client',
          type: kind,
          'http.request.method': method,
          ...urlAttributes(client, url),
          'server.address': host,
        },
      });
      if (!isRecorded(span)) return undefined;
      running.set(request, { span, startedAt: performance.now() });
      attempt(() => options.onRequestSpanStart?.(span, { url, method }));
      return span;
    },
    requestEnded(request, end: PageRequestEnd) {
      const started = running.get(request);
      if (started === undefined) return;
      running.delete(request);
      const { span } = started;
      const { status, error } = end;
      if (status !== null) setHttpStatus(span, status);
      else if (error !== null) {
        span.setStatus({ code: 2, message: /^Abort/.test(error) ? 'cancelled' : 'internal_error' });
      }
      attempt(() => options.onRequestSpanEnd?.(span, { status, error }));
      if (options.enableHTTPTimings === false || error !== null) {
        span.end();
        return;
      }
      const ended: Waiting = {
        ...started,
        request,
        endTime: client.telemetry.timestamp(),
        cancel: client.telemetry.schedule(() => {
          finish(ended);
        }, TIMING_WAIT_MS),
      };
      waiting.add(ended);
    },
    settle() {
      for (const ended of [...waiting]) finish(ended);
    },
    stop() {
      stopObserving();
    },
  };
}
