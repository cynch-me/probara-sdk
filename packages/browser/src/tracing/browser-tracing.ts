/**
 * The tracing of a page: a span for its load and one for each navigation, open while things happen
 * in them, with the requests, resources, long tasks and web vitals inside.
 */
import {
  getCurrentClient,
  propagationContextOf,
  spanToJSON,
  startIdleSpan,
  startInactiveSpan,
  type Client,
  type IdleSpan,
  type IdleSpanOptions,
  type IncomingTrace,
  type Integration,
  type Span,
  type StartSpanOptions,
} from '@probara/error-core';
import { listenToPage, type PageListener } from '../page-listeners.js';
import { traceLongTasks } from './long-tasks.js';
import { addNavigationTimings, addPaints, addResources, deviceAttributes } from './page-timings.js';
import { previousTrace, type LinkPreviousTrace } from './previous-trace.js';
import { traceRequests, type RequestTracingOptions } from './requests.js';
import { attempt, epochSeconds, navigationEntry, urlAttributes } from './timing.js';
import { sendVitalSpan } from './web-vital-spans.js';
import { measureWebVitals, type FinalWebVital, type WebVitals } from './web-vitals.js';

export interface BrowserTracingOptions
  extends
    RequestTracingOptions,
    Pick<IdleSpanOptions, 'idleTimeout' | 'finalTimeout' | 'childSpanTimeout'> {
  /** Records the load of the page: on unless false. */
  instrumentPageLoad?: boolean;
  /** Records each change of the page's URL as a navigation: on unless false, for a router that does it. */
  instrumentNavigation?: boolean;
  /** Records the return of a page from the back-forward cache: on unless false. */
  instrumentBfcacheRestore?: boolean;
  /** Ends the span of the page as it is hidden: on unless false. */
  markBackgroundSpan?: boolean;
  /** Takes a navigation nobody asked for as a redirect of the one before: on unless false. */
  detectRedirects?: boolean;
  /** Measures the slowest interaction: on unless false. */
  enableInp?: boolean;
  /** Records long tasks, where long animation frames are not: on unless false. */
  enableLongTask?: boolean;
  /** Records long animation frames, where the browser knows them: on unless false. */
  enableLongAnimationFrame?: boolean;
  /** Keeps the span of the page load open until `reportPageLoaded()`. Off unless true. */
  enableReportPageLoaded?: boolean;
  webVitals?: {
    /** Web vitals never sent. */
    ignore?: readonly FinalWebVital[];
    /** Measures them again after a return from the back-forward cache: on unless false. */
    bfcacheNavigations?: boolean;
  };
  /** Kinds of resources never recorded, such as `resource.css`. */
  ignoreResourceSpans?: readonly string[];
  /** Where the trace before each one is remembered, to link both: `in-memory` unless given. */
  linkPreviousTrace?: LinkPreviousTrace;
  /** Samples each trace as the one before it. Off unless true. */
  consistentTraceSampling?: boolean;
  /** Changes the options of a page load or navigation before it starts. */
  beforeStartSpan?: (options: StartSpanOptions) => StartSpanOptions;
}

/** Called just before a span of the page ends, with when it started on the page's clock. */
export type PageSpanFinisher = (span: Span, since: number) => void;

export interface PageTracing {
  startPageLoad(options: StartSpanOptions, trace?: IncomingTrace): Span;
  startNavigation(options: StartSpanOptions, url?: string): Span;
  /** Names the open page load or navigation after its route, unless the app named it. */
  setRoute(route: string, url: string, router: string): void;
  /** Starts a span for what a click does; none during a page load or navigation. */
  startInteraction(options: StartSpanOptions): void;
  reportPageLoaded(): void;
  /** Adds to what each span of the page gets as it ends. */
  addFinisher(finisher: PageSpanFinisher): void;
}

const REDIRECT_MS = 1500;
const CRAWLER =
  /(?:google|bing|yandex|baidu|duckduck|apple|petal|semrush|ahrefs|gpt|claude|perplexity|facebook|twitter|linkedin|slack|discord|telegram)-?bot|mediapartners-google|google-inspectiontool|storebot|adsbot|slurp|crawler|spider|facebookexternalhit/i;

const tracings = /* @__PURE__ */ new WeakMap<Client, PageTracing>();

/** The tracing of the page of `client`; none without `browserTracingIntegration`. */
export function pageTracingOf(client: Client | undefined): PageTracing | undefined {
  return client === undefined ? undefined : tracings.get(client);
}

/** The trace the server wrote in the page, or in its `Server-Timing` header. */
function traceOfDocument(): IncomingTrace {
  const meta = (name: string): string | undefined =>
    document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
  const sentryTrace = meta('sentry-trace');
  const traceparent = meta('traceparent');
  if (sentryTrace !== undefined || traceparent !== undefined) {
    return { sentryTrace, traceparent, baggage: meta('baggage') };
  }
  const timings = navigationEntry()?.serverTiming ?? [];
  const timing = (name: string): string | undefined =>
    timings.find((entry) => entry.name === name)?.description;
  return {
    sentryTrace: timing('sentry-trace'),
    traceparent: timing('traceparent'),
    baggage: timing('baggage'),
  };
}

interface Current {
  idle: IdleSpan;
  kind: 'pageload' | 'navigation' | 'interaction';
  /** On the clock of the performance entries. */
  startedAt: number;
}

function createPageTracing(
  client: Client,
  options: BrowserTracingOptions,
): PageTracing & { listener: PageListener } {
  const previous = previousTrace(
    client,
    options.linkPreviousTrace ?? 'in-memory',
    options.consistentTraceSampling === true,
  );
  const requests = traceRequests(client, options);
  const finishers: PageSpanFinisher[] = [];
  const stops: (() => void)[] = [];
  const { endpoint } = client.dsn;
  const { tunnel } = client.telemetry.options;
  const ownUrls = [endpoint.split('?')[0] ?? endpoint, ...(tunnel === undefined ? [] : [tunnel])];
  let current: Current | undefined;
  let pageLoad: Span | undefined;
  let vitals: WebVitals | undefined;
  let lastInput = -Infinity;

  const running = (): Current | undefined =>
    current?.idle.span.isRecording() === true ? current : undefined;

  function isLeftOut(op: string, url: string): boolean {
    return (
      options.ignoreResourceSpans?.includes(op) === true ||
      ownUrls.some((own) => url.startsWith(own))
    );
  }

  function beforeFinish(span: Span, kind: Current['kind'], since: number): void {
    const steps: (() => void)[] = [
      ...(kind === 'pageload'
        ? [
            () => {
              addNavigationTimings(client, span);
            },
            () => {
              addPaints(client, span, vitals?.hiddenAt() ?? Infinity);
            },
          ]
        : []),
      () => {
        addResources(client, span, since, isLeftOut);
      },
      ...finishers.map((finisher) => () => {
        finisher(span, since);
      }),
    ];
    for (const step of steps) attempt(step);
  }

  function open(
    kind: Current['kind'],
    given: StartSpanOptions,
    startedAt: number,
    idle: IdleSpanOptions = {},
  ): Span {
    const { traceId } = client.telemetry.scopes.propagationOf(client.isolationScope);
    const link = previous.linkFrom(traceId);
    const started = startIdleSpan(
      {
        ...given,
        attributes: { ...link.attributes, ...given.attributes },
        links: [...link.links, ...(given.links ?? [])],
      },
      {
        idleTimeout: options.idleTimeout ?? 1000,
        ...(options.finalTimeout === undefined ? {} : { finalTimeout: options.finalTimeout }),
        ...(options.childSpanTimeout === undefined
          ? {}
          : { childSpanTimeout: options.childSpanTimeout }),
        ...idle,
        beforeFinish(span) {
          beforeFinish(span, kind, startedAt);
        },
      },
    );
    current = { idle: started, kind, startedAt };
    previous.remember(started.span);
    return started.span;
  }

  /** The options of a page load or navigation, as the application changes them. */
  function described(options_: StartSpanOptions, op: string, url: string): StartSpanOptions {
    const { 'url.path': path, 'url.full': full } = attempt(() => urlAttributes(client, url)) ?? {};
    const asked: StartSpanOptions = {
      ...options_,
      op,
      attributes: {
        'sentry.origin': `auto.${op}.browser`,
        'url.path': path,
        'url.full': full,
        ...attempt(deviceAttributes),
        ...options_.attributes,
      },
    };
    return attempt(() => options.beforeStartSpan?.(asked)) ?? asked;
  }

  function startPageLoad(given: StartSpanOptions, trace?: IncomingTrace): Span {
    const asked = described(given, 'pageload', location.href);
    running()?.idle.finish('cancelled');
    const incoming = trace ?? attempt(traceOfDocument) ?? {};
    if (incoming.sentryTrace !== undefined || incoming.traceparent !== undefined) {
      client.startTrace(propagationContextOf(client, incoming));
    } else if (options.consistentTraceSampling === true) {
      client.startTrace(previous.next());
    }
    const reported = options.enableReportPageLoaded === true;
    const loading = document.readyState === 'loading';
    const span = open('pageload', { startTime: epochSeconds(client, 0), ...asked }, 0, {
      autoFinish: !reported && !loading,
    });
    pageLoad = span;
    const started = current;
    if (loading && !reported) {
      const onReady = (): void => {
        started?.idle.enableAutoFinish();
      };
      document.addEventListener('readystatechange', onReady, { once: true });
      stops.push(() => {
        document.removeEventListener('readystatechange', onReady);
      });
    }
    return span;
  }

  function startNavigation(given: StartSpanOptions, url = location.href): Span {
    const asked = described(given, 'navigation', url);
    vitals?.left();
    requests.settle();
    running()?.idle.finish('cancelled');
    client.startTrace(previous.next());
    return open('navigation', asked, performance.now());
  }

  function isRedirect(): boolean {
    const now = performance.now();
    const view = running();
    return (
      options.detectRedirects !== false &&
      view !== undefined &&
      view.kind !== 'interaction' &&
      now - view.startedAt <= REDIRECT_MS &&
      now - lastInput > REDIRECT_MS
    );
  }

  const onInput = (): void => {
    lastInput = performance.now();
  };

  const onPageShow = (event: PageTransitionEvent): void => {
    if (!event.persisted) return;
    attempt(() => {
      if (options.instrumentBfcacheRestore !== false) {
        startNavigation({
          name: 'Navigation',
          attributes: {
            'sentry.origin': 'auto.navigation.browser.bfcache',
            'browser.navigation.type': 'back-forward-cache',
          },
        });
      }
      if (options.webVitals?.bfcacheNavigations !== false) vitals?.restored(event.timeStamp);
    });
  };

  const listener: PageListener = {
    start() {
      for (const type of ['click', 'keydown']) {
        addEventListener(type, onInput, { capture: true, passive: true });
        stops.push(() => {
          removeEventListener(type, onInput, true);
        });
      }
      addEventListener('pageshow', onPageShow);
      stops.push(() => {
        removeEventListener('pageshow', onPageShow);
      });
      if (options.instrumentPageLoad !== false) startPageLoad({ name: 'Pageload' });
      requests.start();
      stops.push(
        requests.stop,
        traceLongTasks(client, {
          frames: options.enableLongAnimationFrame !== false,
          tasks: options.enableLongTask !== false,
          since: () => current?.startedAt ?? 0,
        }),
      );
      const ignored = options.webVitals?.ignore ?? [];
      vitals = measureWebVitals({
        view: () => (current === undefined ? undefined : { span: current.idle.span, pageLoad }),
        report: (vital, view) => {
          sendVitalSpan(client, vital, view);
        },
        measures: (vital) =>
          !ignored.includes(vital) && (vital !== 'inp' || options.enableInp !== false),
      });
      stops.push(vitals.stop);
    },
    navigated() {
      if (options.instrumentNavigation === false) return true;
      const given = { name: 'Navigation' };
      if (isRedirect()) {
        startInactiveSpan(described(given, 'navigation.redirect', location.href)).end();
      } else {
        startNavigation(given);
      }
      return true;
    },
    requestStarted: requests.requestStarted,
    requestEnded: requests.requestEnded,
    hidden(leaving) {
      requests.settle();
      const idle = running()?.idle;
      if (idle !== undefined && (leaving || options.markBackgroundSpan !== false)) {
        if (!leaving) {
          idle.span
            .setStatus({ code: 2, message: 'cancelled' })
            .setAttribute('sentry.cancellation_reason', 'document.hidden');
        }
        idle.finish('documentHidden');
      }
      vitals?.hidden();
    },
    stop() {
      requests.settle();
      running()?.idle.finish();
      for (const stop of stops.splice(0)) attempt(stop);
    },
  };

  return {
    listener,
    startPageLoad,
    startNavigation,
    setRoute(route, url, router) {
      const view = running();
      if (view === undefined || view.kind === 'interaction') return;
      const { span } = view.idle;
      const source = spanToJSON(span).data['sentry.segment.name.source'];
      if (source !== undefined && source !== 'url') return;
      const { 'url.path': path, 'url.full': full } = urlAttributes(client, url);
      span.updateName(route).setAttributes({
        'sentry.origin': `auto.${view.kind}.${router}`,
        'sentry.segment.name.source': 'route',
        'url.template': route,
        'url.path': path,
        'url.full': full,
      });
    },
    startInteraction(given) {
      const view = running();
      if (view !== undefined && view.kind !== 'interaction') return;
      view?.idle.finish('interactionInterrupted');
      open('interaction', given, performance.now());
    },
    reportPageLoaded() {
      if (current?.kind === 'pageload') current.idle.finish();
    },
    addFinisher(finisher) {
      finishers.push(finisher);
    },
  };
}

/**
 * Traces the page by itself, with `tracesSampleRate` or `tracesSampler`: its load, its
 * navigations, its requests, what blocked it and its web vitals.
 */
export function browserTracingIntegration(options: BrowserTracingOptions = {}): Integration {
  return {
    name: 'BrowserTracing',
    setup(client) {
      if (CRAWLER.test(navigator.userAgent)) return;
      const { listener, ...tracing } = createPageTracing(client, options);
      tracings.set(client, tracing);
      listenToPage(client, listener);
    },
  };
}

/**
 * Starts the span of the page load, for a router that knows its route; `trace` is the one it
 * continues, that of the document unless given. Set `instrumentPageLoad: false`. `undefined` without
 * `browserTracingIntegration`.
 */
export function startBrowserTracingPageLoadSpan(
  options: StartSpanOptions,
  trace?: IncomingTrace,
): Span | undefined {
  return attempt(() => pageTracingOf(getCurrentClient())?.startPageLoad(options, trace));
}

/**
 * Starts the span of a navigation to `url`, the page's unless given, for a router that knows its
 * route: it ends the span before it and starts a trace. Set `instrumentNavigation: false`.
 */
export function startBrowserTracingNavigationSpan(
  options: StartSpanOptions,
  { url }: { url?: string } = {},
): Span | undefined {
  return attempt(() => pageTracingOf(getCurrentClient())?.startNavigation(options, url));
}

/**
 * Names the page load or navigation that is open after its `route`, such as `/orders/:id`, and the
 * events that follow, for a router that knows the route only once it started. A name the app gave
 * stays. `router` tells which one in the origin of the span. Nothing without
 * `browserTracingIntegration`.
 */
export function setBrowserTracingRoute(
  route: string,
  { url = location.href, router = 'browser' }: { url?: string; router?: string } = {},
): void {
  attempt(() => {
    const client = getCurrentClient();
    const tracing = pageTracingOf(client);
    if (client === undefined || tracing === undefined) return;
    client.updateScope((scope) => {
      scope.setTransactionName(route);
    });
    tracing.setRoute(route, url, router);
  });
}

/** Ends the span of the page load, with `enableReportPageLoaded`. */
export function reportPageLoaded(): void {
  attempt(() => pageTracingOf(getCurrentClient())?.reportPageLoaded());
}
