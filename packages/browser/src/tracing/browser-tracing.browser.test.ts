/**
 * The spans a page sends by itself in a real Chromium, as they reach the ingest: its load, its
 * navigations, its requests, what blocked it and its web vitals.
 */
import { SHARED_CAPTURE_KEY } from '@probara/vis-capture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import {
  browserTracingIntegration,
  captureMessage,
  close,
  elementTimingIntegration,
  flush,
  getActiveSpan,
  init,
  interactionsIntegration,
  reportPageLoaded,
  setBrowserTracingRoute,
  startBrowserTracingNavigationSpan,
  startBrowserTracingPageLoadSpan,
  startSpan,
  userTimingIntegration,
  type BrowserOptions,
  type BrowserTracingOptions,
} from '../index.js';

type Json = Record<string, unknown>;
type Sent = Json & { name: string; span_id: string; trace_id: string; attributes: Json };

const TRACE = '0123456789abcdef0123456789abcdef';
const PARENT = 'fedcba9876543210';
const originalFetch = globalThis.fetch;
const originalUrl = location.href;

let items: { type: unknown; payload: Json }[] = [];
let requests: { url: string; headers: Headers }[] = [];
let answer: (url: string, init: RequestInit) => Promise<Response> = () =>
  Promise.resolve(new Response('{}'));

function receive(envelope: string): void {
  const lines = envelope.split('\n').slice(1);
  for (let index = 0; index + 1 < lines.length; index += 2) {
    const header = JSON.parse(lines[index] ?? '{}') as Json;
    items.push({ type: header['type'], payload: JSON.parse(lines[index + 1] ?? '{}') as Json });
  }
}

beforeEach(() => {
  items = [];
  requests = [];
  answer = () => Promise.resolve(new Response('{}'));
  globalThis.fetch = (input: RequestInfo | URL, given: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href).href;
    if (!url.startsWith('https://ingest.probara.test/')) {
      requests.push({ url, headers: new Headers(given.headers) });
      return answer(url, given);
    }
    receive(new TextDecoder().decode(given.body as Uint8Array));
    return Promise.resolve(Response.json({}));
  };
});

afterEach(async () => {
  await close();
  vi.restoreAllMocks();
  history.replaceState(null, '', originalUrl);
  Reflect.deleteProperty(globalThis, SHARED_CAPTURE_KEY);
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
  document.head.querySelectorAll('meta[name="sentry-trace"], meta[name="baggage"]').forEach((m) => {
    m.remove();
  });
  document.body.replaceChildren();
});

function start(
  tracing: BrowserTracingOptions = {},
  options: Partial<BrowserOptions> & { more?: ReturnType<typeof browserTracingIntegration>[] } = {},
): void {
  const { more = [], ...rest } = options;
  init({
    dsn: 'https://pek_browser@ingest.probara.test/',
    autoSessionTracking: false,
    tracesSampleRate: 1,
    integrations: [browserTracingIntegration({ idleTimeout: 60, ...tracing }), ...more],
    ...rest,
  });
}

const spans = (): Sent[] =>
  items.flatMap(({ type, payload }) => (type === 'span' ? (payload['items'] as Sent[]) : []));
const attr = (span: Json | undefined, key: string): unknown =>
  ((span?.['attributes'] as Json | undefined)?.[key] as Json | undefined)?.['value'];
const withOp = (op: string): Sent[] => spans().filter((span) => attr(span, 'sentry.op') === op);
const seconds = (span: Json | undefined): number =>
  (span?.['end_timestamp'] as number) - (span?.['start_timestamp'] as number);
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function sent(op: string, count = 1): Promise<Sent[]> {
  for (let turn = 0; turn < 150; turn += 1) {
    await flush();
    if (withOp(op).length >= count) return withOp(op);
    await wait(20);
  }
  throw new Error(
    `no ${op} among ${spans()
      .map((span) => String(attr(span, 'sentry.op')))
      .join()}`,
  );
}

function hide(): void {
  const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  state.mockRestore();
}

function block(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

/** Hides the interactions of the tests before, which the browser hands to each new observer. */
function onlyNewInteractions(): void {
  const observe: (this: PerformanceObserver, options?: PerformanceObserverInit) => void =
    Reflect.get(PerformanceObserver.prototype, 'observe');
  vi.spyOn(PerformanceObserver.prototype, 'observe').mockImplementation(function (
    this: PerformanceObserver,
    options = {},
  ) {
    const interactions = options.type === 'event' || options.type === 'first-input';
    observe.call(this, interactions ? { ...options, buffered: false } : options);
  });
}

/** Forgets the last click or key press, which keeps a navigation from being a redirect. */
const NO_REDIRECTS = { detectRedirects: false };

async function paint(): Promise<HTMLElement> {
  const text = document.createElement('p');
  text.id = 'headline';
  text.textContent = 'What the visitor came for';
  text.style.fontSize = '40px';
  text.style.margin = '0';
  document.body.append(text);
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));
  return text;
}

describe('the load of a page', () => {
  it('is a span from its time origin, with its phases, resources, paints and web vitals', async () => {
    await paint();
    const image = document.createElement('img');
    image.src = '/logo.svg?token=s3cr3t-value';
    document.body.append(image);
    await new Promise((resolve) => {
      image.onload = resolve;
      image.onerror = resolve;
    });
    start();
    const [root] = await sent('pageload');
    expect(root).toMatchObject({ name: 'Pageload', is_segment: true, status: 'ok' });
    expect(root).not.toHaveProperty('parent_span_id');
    expect(root?.['start_timestamp']).toBeCloseTo(performance.timeOrigin / 1000, 2);
    expect(root?.attributes).toMatchObject({
      'sentry.origin': { value: 'auto.pageload.browser' },
      'sentry.idle_span_finish_reason': { value: 'idleTimeout' },
      'url.path': { value: location.pathname },
      'browser.web_vital.ttfb.value': { unit: 'millisecond' },
      'browser.web_vital.ttfb.request_time': { unit: 'millisecond' },
      'browser.web_vital.fp.value': { unit: 'millisecond' },
      'browser.web_vital.fcp.value': { unit: 'millisecond' },
      'browser.performance.time_origin': {
        value: Math.round(performance.timeOrigin * 1000) / 1e6,
      },
      'device.processor_count': { value: navigator.hardwareConcurrency },
      'network.connection.effective_type': { type: 'string' },
    });
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    expect(attr(root, 'browser.web_vital.ttfb.value')).toBe(navigation.responseStart);
    expect(attr(root, 'browser.web_vital.fcp.value')).toBe(fcp?.startTime);
    const children = spans().filter((span) => span !== root);
    expect(new Set(children.map((span) => span['parent_span_id']))).toEqual(
      new Set([root?.span_id]),
    );
    const [request] = withOp('browser.request');
    expect(request?.name).toBe('Request');
    expect(seconds(request) * 1000).toBeCloseTo(
      navigation.responseEnd - navigation.requestStart,
      0,
    );
    expect(withOp('browser.response').map((span) => span.name)).toEqual(['Response']);
    expect(withOp('browser.paint').map((span) => attr(span, 'browser.paint.type'))).toEqual(
      expect.arrayContaining(['first-paint', 'first-contentful-paint']),
    );
    const logo = withOp('resource.img').find((span) =>
      String(attr(span, 'url.full')).includes('logo.svg'),
    );
    expect(logo).toMatchObject({
      name: location.hostname,
      attributes: {
        'sentry.origin': { value: 'auto.resource.browser.metrics' },
        'url.path': { value: '/logo.svg' },
        'url.domain': { value: location.hostname },
        'server.address': { value: location.hostname },
        'http.request.same_origin': { value: true },
        'http.response.size': { type: 'integer' },
      },
    });
    expect(JSON.stringify(items)).not.toContain('s3cr3t-value');
    expect(withOp('resource.fetch').concat(withOp('resource.xmlhttprequest'))).toEqual([]);
  });

  it('continues the trace the server wrote in the page', async () => {
    for (const [name, content] of [
      ['sentry-trace', `${TRACE}-${PARENT}-1`],
      ['baggage', `sentry-trace_id=${TRACE},sentry-sample_rate=0.5,sentry-sampled=true`],
    ] as const) {
      const meta = document.createElement('meta');
      meta.name = name;
      meta.content = content;
      document.head.append(meta);
    }
    start({}, { tracesSampleRate: 0 });
    captureMessage('early');
    const [root] = await sent('pageload');
    expect(root).toMatchObject({ trace_id: TRACE, parent_span_id: PARENT, is_segment: true });
    const event = items.find(({ type }) => type === 'event');
    expect(event?.payload['contexts']).toMatchObject({
      trace: { trace_id: TRACE, span_id: root?.span_id },
    });
  });

  it('continues the trace of the Server-Timing header when the page has none', async () => {
    const [navigation] = performance.getEntriesByType('navigation');
    const read = performance.getEntriesByType.bind(performance);
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type) =>
      type !== 'navigation'
        ? read(type)
        : [
            new Proxy(navigation as PerformanceNavigationTiming, {
              get: (entry, key) =>
                key === 'serverTiming'
                  ? [{ name: 'sentry-trace', description: `${TRACE}-${PARENT}-1` }]
                  : (Reflect.get(entry, key, entry) as unknown),
            }),
          ],
    );
    start();
    expect((await sent('pageload'))[0]).toMatchObject({ trace_id: TRACE, parent_span_id: PARENT });
  });

  it('waits for reportPageLoaded when asked to', async () => {
    start({ enableReportPageLoaded: true });
    await wait(150);
    expect(getActiveSpan()).toBeDefined();
    reportPageLoaded();
    expect(getActiveSpan()).toBeUndefined();
    expect(await sent('pageload')).toHaveLength(1);
  });

  it('ends with the page hidden, cancelled, and goes in the same flush', () => {
    start({ idleTimeout: 5000 });
    hide();
    const [root] = withOp('pageload');
    expect(root?.['status']).toBe('ok');
    expect(root?.attributes).toMatchObject({
      'sentry.cancellation_reason': { value: 'document.hidden' },
      'sentry.idle_span_finish_reason': { value: 'documentHidden' },
      'sentry.status.message': { value: 'cancelled' },
    });
  });

  it('ends as the page is left, in a beacon', async () => {
    const beacons: Blob[] = [];
    vi.spyOn(navigator, 'sendBeacon').mockImplementation((_, body) => {
      beacons.push(body as Blob);
      return true;
    });
    start({ idleTimeout: 5000, markBackgroundSpan: false });
    hide();
    expect(withOp('pageload')).toEqual([]);
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    window.dispatchEvent(new PageTransitionEvent('pageshow'));
    for (const beacon of beacons) receive(await beacon.text());
    expect(attr(withOp('pageload')[0], 'sentry.idle_span_finish_reason')).toBe('documentHidden');
  });
});

describe('a navigation', () => {
  it('ends the span before it and starts a trace of its own, linked to the last one', async () => {
    start({ idleTimeout: 400, ...NO_REDIRECTS });
    history.pushState(null, '', '/cart?coupon=x&token=s3cr3t-value#top');
    startSpan({ name: 'render' }, () => undefined);
    captureMessage('in the cart');
    const [[navigation], [load]] = await Promise.all([sent('navigation'), sent('pageload')]);
    expect(attr(load, 'sentry.idle_span_finish_reason')).toBe('cancelled');
    expect(navigation?.trace_id).not.toBe(load?.trace_id);
    expect(navigation).toMatchObject({
      name: 'Navigation',
      is_segment: true,
      attributes: {
        'sentry.origin': { value: 'auto.navigation.browser' },
        'url.path': { value: '/cart' },
        'sentry.previous_trace': { value: `${String(load?.trace_id)}-${String(load?.span_id)}-1` },
      },
      links: [
        {
          trace_id: load?.trace_id,
          span_id: load?.span_id,
          sampled: true,
          attributes: { 'sentry.link.type': { value: 'previous_trace' } },
        },
      ],
    });
    expect(String(attr(navigation, 'url.full'))).toContain('/cart?coupon=x&token=');
    expect(JSON.stringify(items)).not.toContain('s3cr3t-value');
    expect(spans().find((span) => span.name === 'render')?.['parent_span_id']).toBe(
      navigation?.span_id,
    );
    const event = items.find(({ type }) => type === 'event');
    expect(event?.payload['contexts']).toMatchObject({ trace: { trace_id: navigation?.trace_id } });
  });

  it('is a redirect inside the span before it when nobody asked for it', async () => {
    start({ idleTimeout: 200, instrumentPageLoad: false });
    history.pushState(null, '', '/login');
    history.replaceState(null, '', '/login/sso');
    const [redirect] = await sent('navigation.redirect');
    const [navigation, ...others] = await sent('navigation');
    expect(others).toEqual([]);
    expect(attr(navigation, 'url.path')).toBe('/login');
    expect(redirect).toMatchObject({
      parent_span_id: navigation?.span_id,
      trace_id: navigation?.trace_id,
      attributes: { 'url.path': { value: '/login/sso' } },
    });
  });

  it('is not a redirect just after a click', async () => {
    const button = document.createElement('button');
    button.textContent = 'Next';
    document.body.append(button);
    start({ idleTimeout: 200, instrumentPageLoad: false });
    history.pushState(null, '', '/one');
    await userEvent.click(button);
    history.pushState(null, '', '/two');
    expect((await sent('navigation', 2)).map((span) => attr(span, 'url.path'))).toEqual([
      '/one',
      '/two',
    ]);
  });

  it('starts, with web vitals of its own, when the page comes back from the back-forward cache', async () => {
    start();
    await paint();
    await sent('pageload');
    hide();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    const [navigation] = await sent('navigation');
    hide();
    for (const op of ['ui.webvital.lcp', 'ui.webvital.cls']) {
      expect((await sent(op, 2)).map((span) => span['parent_span_id'])).toEqual([
        withOp('pageload')[0]?.span_id,
        navigation?.span_id,
      ]);
    }
    expect(attr(withOp('ui.webvital.lcp')[1], 'browser.web_vital.lcp.value')).toBeLessThan(1000);
    expect(navigation?.attributes).toMatchObject({
      'sentry.origin': { value: 'auto.navigation.browser.bfcache' },
      'browser.navigation.type': { value: 'back-forward-cache' },
    });
  });

  it('is left to a router that names it', async () => {
    start({ instrumentPageLoad: false, instrumentNavigation: false, idleTimeout: 100 });
    const load = startBrowserTracingPageLoadSpan(
      { name: '/orders/:id', attributes: { 'sentry.origin': 'auto.pageload.router' } },
      { sentryTrace: `${TRACE}-${PARENT}-1` },
    );
    load?.end();
    const span = startBrowserTracingNavigationSpan(
      { name: '/cart/:step', attributes: { 'sentry.segment.name.source': 'route' } },
      { url: '/cart/2' },
    );
    const { traceId } = span?.spanContext() ?? {};
    history.pushState(null, '', '/cart/2');
    captureMessage('routed');
    const [navigation] = await sent('navigation');
    expect(navigation).toMatchObject({
      name: '/cart/:step',
      trace_id: traceId,
      attributes: {
        'url.path': { value: '/cart/2' },
        'sentry.segment.name.source': { value: 'route' },
      },
    });
    const event = items.find(({ type }) => type === 'event');
    expect(event?.payload['contexts']).toMatchObject({ trace: { trace_id: traceId } });
    expect(withOp('pageload')[0]).toMatchObject({
      name: '/orders/:id',
      trace_id: TRACE,
      parent_span_id: PARENT,
      attributes: { 'sentry.origin': { value: 'auto.pageload.router' } },
    });
  });

  it('takes the route a router tells once it started, but not over a name of the app', async () => {
    setBrowserTracingRoute('/early');
    start({ instrumentNavigation: false, idleTimeout: 100 });
    setBrowserTracingRoute('/orders/:id', { url: '/orders/7?token=s3cr3t-value', router: 'shop' });
    captureMessage('routed');
    const [load] = await sent('pageload');
    expect(load).toMatchObject({
      name: '/orders/:id',
      attributes: {
        'sentry.origin': { value: 'auto.pageload.shop' },
        'sentry.segment.name.source': { value: 'route' },
        'url.template': { value: '/orders/:id' },
        'url.path': { value: '/orders/7' },
      },
    });
    expect(attr(load, 'url.full')).not.toContain('s3cr3t-value');
    const event = items.find(({ type }) => type === 'event');
    expect(event?.payload['transaction']).toBe('/orders/:id');
    startBrowserTracingNavigationSpan({
      name: 'mine',
      attributes: { 'sentry.segment.name.source': 'custom' },
    });
    setBrowserTracingRoute('/cart');
    expect((await sent('navigation'))[0]?.name).toBe('mine');
  });

  it('keeps the link through a reload, and its decision, with session storage and consistent sampling', async () => {
    const options = {
      linkPreviousTrace: 'session-storage',
      consistentTraceSampling: true,
      ...NO_REDIRECTS,
    } as const;
    start(options, { tracesSampleRate: 0.4, tracesSampler: () => 1 });
    const [first] = await sent('pageload');
    await close();
    items = [];
    start(options, { tracesSampleRate: 0 });
    const [second] = await sent('pageload');
    expect(second?.trace_id).not.toBe(first?.trace_id);
    expect(second?.attributes).toMatchObject({
      'sentry.previous_trace': { value: `${String(first?.trace_id)}-${String(first?.span_id)}-1` },
      'sentry.previous_trace_sample_rate': { value: 1 },
    });
    history.pushState(null, '', '/next');
    await fetch('/api/a');
    const [navigation] = await sent('navigation');
    expect(attr(navigation, 'sentry.previous_trace')).toContain(second?.trace_id);
    expect(requests[0]?.headers.get('baggage')).toMatch(
      /sentry-sampled=true,.*sentry-sample_rate=1$/,
    );
  });
});

describe('the requests of a page', () => {
  it('are spans that their headers name, with the phases the browser measured', async () => {
    answer = (url, given) => originalFetch(url, given);
    start({ idleTimeout: 400 });
    const url = `/api/orders?page=2&token=s3cr3t-value`;
    const response = await fetch(url, { method: 'post', body: 'private body' });
    await response.text();
    const [span] = await sent('http.client');
    const [root] = await sent('pageload');
    const name = `POST ${location.hostname}`;
    expect(span).toMatchObject({
      name,
      trace_id: root?.trace_id,
      parent_span_id: root?.span_id,
      attributes: {
        'sentry.origin': { value: 'auto.http.browser' },
        'sentry.kind': { value: 'client' },
        type: { value: 'fetch' },
        'http.request.method': { value: 'POST' },
        'http.response.status_code': { value: response.status },
        'url.path': { value: '/api/orders' },
        'url.scheme': { value: 'http' },
        'url.domain': { value: location.hostname },
        'server.address': { value: location.hostname },
        'http.request.time_to_first_byte': { type: 'double' },
        'network.protocol.name': { value: 'http' },
      },
    });
    const started = span?.['start_timestamp'] as number;
    const requestStart = attr(span, 'http.request.request_start') as number;
    const responseStart = attr(span, 'http.request.response_start') as number;
    expect(requestStart).toBeGreaterThanOrEqual(started - 0.002);
    expect(responseStart).toBeGreaterThanOrEqual(requestStart);
    expect(attr(span, 'url.query')).toMatch(/^page=2&token=/);
    expect(requests[0]?.headers.get('sentry-trace')).toBe(
      `${String(root?.trace_id)}-${String(span?.span_id)}-1`,
    );
    expect(JSON.stringify(items)).not.toMatch(/s3cr3t-value|private body/);
  });

  it('are spans for XHR too, failed or not, and need no page load around them', async () => {
    start({ instrumentPageLoad: false, enableHTTPTimings: false });
    const load = (url: string): Promise<unknown> =>
      new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.onloadend = () => setTimeout(resolve);
        xhr.open('GET', url);
        xhr.send();
      });
    await load('/@fs/probara-nothing-here');
    await load('blob:nothing');
    answer = () => Promise.reject(new DOMException('stop', 'AbortError'));
    await fetch('https://other.test/late').catch(() => undefined);
    const [missing, broken, aborted] = await sent('http.client', 3);
    expect(missing).toMatchObject({ is_segment: true, attributes: { type: { value: 'xhr' } } });
    expect(attr(missing, 'http.response.status_code')).toBeGreaterThanOrEqual(200);
    expect(broken?.['status']).toBe('error');
    expect(attr(broken, 'sentry.status.message')).toBe('internal_error');
    expect([aborted?.['status'], attr(aborted, 'sentry.status.message')]).toEqual([
      'ok',
      'cancelled',
    ]);
    expect(requests.at(-1)?.headers.has('sentry-trace')).toBe(false);
  });

  it('can be left out, or changed by the page, which its callbacks never break', async () => {
    start({
      enableHTTPTimings: false,
      shouldCreateSpanForRequest: (url) => !url.includes('/health'),
      onRequestSpanStart(span, { url }) {
        span.setAttribute('api', new URL(url).pathname);
        throw new Error('callback');
      },
      onRequestSpanEnd(span, { status }) {
        span.setAttribute('answered', status ?? 0);
      },
    });
    await fetch('/health');
    await fetch('/api/a');
    const found = await sent('http.client');
    expect(found.map((span) => [attr(span, 'api'), attr(span, 'answered')])).toEqual([
      ['/api/a', 200],
    ]);
    await close();
    start({ traceFetch: false });
    items = [];
    await fetch('/api/b');
    await sent('pageload');
    expect(withOp('http.client')).toEqual([]);
  });
});

describe('what the visitor waited for', () => {
  it('sends the largest paint and the layout shifts of the page as it is hidden, once', async () => {
    start();
    const text = await paint();
    const [root] = await sent('pageload');
    await wait(550);
    const banner = document.createElement('div');
    banner.style.height = '200px';
    text.before(banner);
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 60)));
    hide();
    hide();
    const [lcp, ...more] = withOp('ui.webvital.lcp');
    const [cls, ...others] = withOp('ui.webvital.cls');
    expect([more, others]).toEqual([[], []]);
    const common = {
      trace_id: root?.trace_id,
      parent_span_id: root?.span_id,
      is_segment: false,
    };
    const shared = {
      'sentry.pageload.span_id': { value: root?.span_id },
      'sentry.transaction': { value: 'Pageload' },
      'sentry.segment.name': { value: 'Pageload' },
      'sentry.exclusive_time': { value: 0 },
      'user_agent.original': { value: navigator.userAgent },
    };
    expect(lcp).toMatchObject({
      ...common,
      attributes: {
        ...shared,
        'sentry.origin': { value: 'auto.ui.browser.lcp' },
        'browser.web_vital.lcp.value': { unit: 'millisecond' },
        'browser.web_vital.lcp.size': { type: 'integer' },
        'browser.web_vital.lcp.render_time': { unit: 'millisecond' },
      },
    });
    expect(seconds(lcp) * 1000).toBeCloseTo(attr(lcp, 'browser.web_vital.lcp.value') as number, 0);
    expect(cls).toMatchObject({
      ...common,
      attributes: {
        ...shared,
        'sentry.origin': { value: 'auto.ui.browser.cls' },
        'browser.web_vital.cls.source.1': { value: '#headline' },
      },
    });
    expect(attr(cls, 'browser.web_vital.cls.value')).toBeGreaterThan(0);
    expect(attr(cls, 'browser.web_vital.cls.value')).toBeLessThan(1);
  });

  it('sends the slowest interaction, even of an element the page removed', async () => {
    const button = document.createElement('button');
    button.id = 'pay';
    button.dataset['sentryComponent'] = 'PayButton';
    button.textContent = 'Pay';
    button.addEventListener('click', () => {
      block(90);
      button.remove();
    });
    document.body.append(button);
    onlyNewInteractions();
    start();
    const [root] = await sent('pageload');
    await userEvent.click(button);
    await wait(150);
    hide();
    const [inp] = withOp('ui.interaction.click');
    expect(inp).toMatchObject({
      parent_span_id: root?.span_id,
      attributes: {
        'sentry.origin': { value: 'auto.ui.browser.inp' },
        'browser.web_vital.inp.target': { value: '#pay' },
        'ui.component_name': { value: 'PayButton' },
        'browser.web_vital.inp.interaction_type': { value: 'click' },
      },
    });
    const value = attr(inp, 'browser.web_vital.inp.value') as number;
    expect(value).toBeGreaterThanOrEqual(88);
    expect(seconds(inp) * 1000).toBeCloseTo(value, 0);
    expect(attr(inp, 'browser.web_vital.inp.processing_duration')).toBeGreaterThanOrEqual(80);
    const parts = ['input_delay', 'processing_duration', 'presentation_delay'].map(
      (part) => attr(inp, `browser.web_vital.inp.${part}`) as number,
    );
    expect(Math.abs(parts.reduce((sum, part) => sum + part, 0) - value)).toBeLessThan(9);
  });

  it('names the element a slow key was let go on, not the one it was pressed on', async () => {
    const [from, to] = ['kb1', 'kb2'].map((id) => {
      const button = document.createElement('button');
      button.id = id;
      button.textContent = id;
      document.body.append(button);
      return button;
    });
    from?.addEventListener('keydown', () => {
      block(50);
    });
    to?.addEventListener('keyup', () => {
      block(90);
    });
    onlyNewInteractions();
    start();
    await sent('pageload');
    from?.focus();
    await userEvent.keyboard('{Tab>}');
    await wait(120);
    await userEvent.keyboard('{/Tab}');
    await wait(150);
    hide();
    const [inp] = withOp('ui.interaction.press');
    expect(document.activeElement).toBe(to);
    expect(attr(inp, 'browser.web_vital.inp.target')).toBe('#kb2');
  });

  it('leaves out the web vitals the options ignore', async () => {
    start({ enableInp: false, webVitals: { ignore: ['cls', 'lcp'] } });
    await paint();
    await sent('pageload');
    hide();
    expect(withOp('ui.webvital.lcp').concat(withOp('ui.webvital.cls'))).toEqual([]);
  });

  it('records the frames a script made long, with the script', async () => {
    const script = (duration: number, name: string): Json => ({
      duration,
      invoker: 'BUTTON#pay.onclick',
      invokerType: 'event-listener',
      sourceURL: 'https://app.test/cart.js',
      sourceFunctionName: name,
      sourceCharPosition: 120,
    });
    const at = performance.now();
    const frame = (scripts: Json[]): Json => ({ startTime: at, duration: 130, scripts });
    const Observer = PerformanceObserver;
    // external: Chromium reports these entries to top-level pages only, and tests run in a frame.
    class Frames extends Observer {
      readonly #report: PerformanceObserverCallback;
      constructor(report: PerformanceObserverCallback) {
        super(report);
        this.#report = report;
      }
      override observe(options: PerformanceObserverInit): void {
        if (options.type !== 'long-animation-frame') {
          super.observe(options);
          return;
        }
        const entries = [frame([]), frame([script(20, 'track'), script(100, 'total')])];
        this.#report({ getEntries: () => entries } as never, this);
      }
    }
    vi.stubGlobal('PerformanceObserver', Frames);
    start();
    vi.unstubAllGlobals();
    const [root] = await sent('pageload');
    const [found, ...more] = withOp('ui.long_animation_frame');
    expect(more).toEqual([]);
    expect(found).toMatchObject({
      parent_span_id: root?.span_id,
      attributes: {
        'sentry.origin': { value: 'auto.ui.browser.metrics' },
        'browser.script.invoker': { value: 'BUTTON#pay.onclick' },
        'browser.script.invoker_type': { value: 'event-listener' },
        'browser.script.source_char_position': { value: 120 },
        'code.file.path': { value: 'https://app.test/cart.js' },
        'code.function.name': { value: 'total' },
      },
    });
    expect(seconds(found)).toBeCloseTo(0.13, 3);
    expect(withOp('ui.long_task')).toEqual([]);
  });

  it('records long tasks where the browser has no long animation frames, or they are off', async () => {
    start({ idleTimeout: 300, enableLongAnimationFrame: false });
    await wait(10);
    block(80);
    const [task] = await sent('ui.long_task');
    expect(task).toMatchObject({ is_segment: false });
    expect(withOp('ui.long_animation_frame')).toEqual([]);
  });
});

describe('the optional integrations', () => {
  it('sends the marks and measures of the page inside its span', async () => {
    performance.clearMarks();
    performance.clearMeasures();
    performance.mark('hydrated');
    performance.measure('checkout.render', {
      start: 0,
      end: performance.now(),
      detail: { items: 3, cart: { id: 'c1' } },
    });
    performance.mark('noise.1');
    start({}, { more: [userTimingIntegration({ ignore: [/^noise/] })] });
    const [root] = await sent('pageload');
    const [measure] = withOp('measure');
    expect(measure).toMatchObject({
      name: 'checkout.render',
      parent_span_id: root?.span_id,
      attributes: {
        'sentry.origin': { value: 'auto.browser.user_timing.measure' },
        'sentry.browser.measure.detail.items': { value: 3 },
        'sentry.browser.measure.detail.cart': { value: '{"id":"c1"}' },
      },
    });
    const { requestStart } = performance.getEntriesByType(
      'navigation',
    )[0] as PerformanceNavigationTiming;
    expect(measure?.['start_timestamp']).toBeCloseTo(
      (performance.timeOrigin + requestStart) / 1000,
      2,
    );
    expect(withOp('mark').map((span) => span.name)).toEqual(['hydrated']);
  });

  it('measures the elements marked with elementtiming', async () => {
    start({}, { more: [elementTimingIntegration()] });
    const text = document.createElement('h1');
    text.setAttribute('elementtiming', 'hero');
    text.id = 'hero-title';
    text.textContent = 'Hello';
    document.body.append(text);
    let found: Json[] = [];
    for (let turn = 0; turn < 50 && found.length === 0; turn += 1) {
      await wait(20);
      await flush();
      found = items.flatMap(({ type, payload }) =>
        type === 'trace_metric' ? (payload['items'] as Json[]) : [],
      );
    }
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      name: 'ui.element.render_time',
      type: 'distribution',
      unit: 'millisecond',
      attributes: {
        'sentry.origin': { value: 'auto.ui.browser.element_timing' },
        'ui.element.identifier': { value: 'hero' },
        'ui.element.paint_type': { value: 'text-paint' },
        'ui.element.id': { value: 'hero-title' },
        'ui.element.type': { value: 'h1' },
      },
    });
  });

  it('follows what a click started, until the next click', async () => {
    const button = document.createElement('button');
    button.id = 'add';
    button.dataset['sentryComponent'] = 'AddButton';
    button.textContent = 'Add';
    button.addEventListener('click', () => {
      block(60);
      void fetch('/api/cart');
    });
    document.body.append(button);
    start({ idleTimeout: 250, enableHTTPTimings: false }, { more: [interactionsIntegration()] });
    await userEvent.click(button);
    expect(await sent('pageload')).toHaveLength(1);
    expect(withOp('ui.action.click')).toEqual([]);
    items = [];
    await userEvent.click(button);
    await userEvent.click(button);
    const [first, second] = await sent('ui.action.click', 2);
    expect(attr(first, 'sentry.idle_span_finish_reason')).toBe('interactionInterrupted');
    expect(first).toMatchObject({
      name: 'Click',
      is_segment: true,
      attributes: { 'sentry.origin': { value: 'auto.browser.interactions' } },
    });
    expect(withOp('http.client').map((span) => span['parent_span_id'])).toEqual([
      first?.span_id,
      second?.span_id,
    ]);
    const clicks = withOp('ui.interaction.click');
    expect(clicks.map((span) => attr(span, 'browser.web_vital.inp.target'))).toContain('#add');
    expect(clicks.map((span) => attr(span, 'ui.component_name'))).toContain('AddButton');
  });
});

describe('a page whose trace is not sampled', () => {
  it('sends no span, says so to its servers, and links the next trace', async () => {
    let rate = 0;
    start({ idleTimeout: 100, ...NO_REDIRECTS }, { tracesSampler: () => rate });
    await fetch('/api/a');
    const unsampled = requests[0]?.headers.get('sentry-trace');
    expect(unsampled).toMatch(/-0$/);
    hide();
    await flush();
    expect(spans()).toEqual([]);
    rate = 1;
    history.pushState(null, '', '/next');
    const [navigation] = await sent('navigation');
    expect(attr(navigation, 'sentry.previous_trace')).toMatch(
      new RegExp(`^${String(unsampled?.slice(0, 32))}-[0-9a-f]{16}-0$`),
    );
  });
});

describe('what goes wrong in the SDK', () => {
  it('never reaches the page, which still loads, navigates and asks', async () => {
    vi.stubGlobal('PerformanceObserver', undefined);
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(() => {
      throw new Error('no entries');
    });
    start({
      ...NO_REDIRECTS,
      beforeStartSpan() {
        throw new Error('callback');
      },
    });
    history.pushState(null, '', '/next');
    expect((await fetch('/api')).status).toBe(200);
    hide();
    await flush();
    vi.unstubAllGlobals();
    expect(withOp('pageload').concat(withOp('navigation'))).toHaveLength(2);
    expect(withOp('http.client')).toHaveLength(1);
  });

  it('stays out of the way of crawlers, and of a page that does not trace', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    );
    start();
    expect(getActiveSpan()).toBeUndefined();
    await close();
    vi.restoreAllMocks();
    init({
      dsn: 'https://pek_browser@ingest.probara.test/',
      autoSessionTracking: false,
      integrations: [browserTracingIntegration()],
    });
    captureMessage('one');
    history.pushState(null, '', '/next');
    captureMessage('two');
    await flush();
    const traces = items.map(
      ({ payload }) => ((payload['contexts'] as Json)['trace'] as Json)['trace_id'],
    );
    expect(new Set(traces).size).toBe(2);
    expect(spans()).toEqual([]);
  });
});
