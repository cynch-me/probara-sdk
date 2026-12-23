/**
 * Tracing, logs and metrics of the browser SDK in a real Chromium page, through its public API:
 * the envelopes that reach the ingest and the headers that carry the trace to the app's servers.
 */
import { SHARED_CAPTURE_KEY } from '@probara/vis-capture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureCheckIn,
  captureException,
  captureFeedback,
  captureMessage,
  close,
  continueTrace,
  flush,
  getActiveSpan,
  getGlobalScope,
  getTraceData,
  init,
  logger,
  metrics,
  setAttribute,
  setAttributes,
  setUser,
  startSpan,
  traceHeadersFor,
  withScope,
  VERSION,
  type BrowserOptions,
} from './index.js';

type Json = Record<string, unknown>;

interface Envelope {
  header: Json;
  items: { header: Json; payload: Json }[];
}

const HEX_16 = expect.stringMatching(/^[0-9a-f]{16}$/) as unknown;
const HEX_32 = expect.stringMatching(/^[0-9a-f]{32}$/) as unknown;
const NUMBER = expect.any(Number) as unknown;
const TRACE = '0123456789abcdef0123456789abcdef';
const PARENT = 'fedcba9876543210';

const originalFetch = globalThis.fetch;
let sent: Envelope[] = [];
let requests: { url: string; headers: Headers }[] = [];
let answer: () => Response = () => Response.json({});

function decode(body: Uint8Array): Envelope {
  const lines = new TextDecoder().decode(body).split('\n');
  const parsed = lines.filter((line) => line !== '').map((line) => JSON.parse(line) as Json);
  const [header = {}, ...rest] = parsed;
  const items: Envelope['items'] = [];
  for (let index = 0; index + 1 < rest.length; index += 2) {
    items.push({ header: rest[index] ?? {}, payload: rest[index + 1] ?? {} });
  }
  return { header, items };
}

beforeEach(() => {
  sent = [];
  requests = [];
  answer = () => Response.json({});
  globalThis.fetch = (input: RequestInfo | URL, requestInit: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://ingest.probara.test/')) {
      sent.push(decode(requestInit.body as Uint8Array));
      return Promise.resolve(answer());
    }
    requests.push({
      url,
      headers: new Headers(requestInit.headers ?? (input instanceof Request ? input.headers : {})),
    });
    return Promise.resolve(new Response('{}'));
  };
});

afterEach(async () => {
  await close();
  Reflect.deleteProperty(globalThis, SHARED_CAPTURE_KEY);
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
});

function start(options: Partial<BrowserOptions> = {}): void {
  init({
    dsn: 'https://pek_browser@ingest.probara.test/',
    release: 'shop@2.0.0',
    environment: 'staging',
    autoSessionTracking: false,
    ...options,
  });
}

const itemsOf = (type: string): Json[] =>
  sent.flatMap((envelope) =>
    envelope.items
      .filter((item) => item.header['type'] === type)
      .flatMap((item) => (item.payload['items'] as Json[] | undefined) ?? [item.payload]),
  );

const text = (value: unknown) => ({ value, type: 'string' });

describe('the telemetry of a page', () => {
  it('sends spans, logs and metrics in envelopes of their own, each linked to its trace', async () => {
    start({ tracesSampleRate: 1 });
    setUser({ id: 'u-7', email: 'ada@example.com' });
    setAttribute('plan', 'pro');
    startSpan({ name: 'checkout', op: 'ui.action' }, () => {
      logger.info(logger.fmt`paid ${3} items`);
      metrics.distribution('cart.size', 3, { unit: 'item' });
    });
    await flush();

    const common = {
      'sentry.sdk.name': text('probara.javascript.browser'),
      'sentry.sdk.version': text(VERSION),
      'sentry.release': text('shop@2.0.0'),
      'sentry.environment': text('staging'),
      'user.id': text('u-7'),
      plan: text('pro'),
    };
    const settings = { infer_ip: 'never', infer_user_agent: 'auto' };
    const base = {
      sent_at: expect.any(String) as unknown,
      sdk: expect.objectContaining({ name: 'probara.javascript.browser' }) as unknown,
    };
    const [spans, logs, measured] = sent;
    expect(sent).toHaveLength(3);
    const context = {
      trace_id: spans?.header['trace'] && (spans.header['trace'] as Json)['trace_id'],
      span_id: (spans?.items[0]?.payload['items'] as Json[])[0]?.['span_id'],
    };
    expect(spans).toEqual({
      header: {
        ...base,
        trace: {
          trace_id: HEX_32,
          public_key: 'pek_browser',
          release: 'shop@2.0.0',
          environment: 'staging',
          transaction: 'checkout',
          sampled: 'true',
          sample_rand: expect.stringMatching(/^0(\.\d+)?$/) as unknown,
          sample_rate: '1',
        },
      },
      items: [
        {
          header: {
            type: 'span',
            item_count: 1,
            content_type: 'application/vnd.sentry.items.span.v2+json',
            length: NUMBER,
          },
          payload: {
            version: 2,
            ingest_settings: settings,
            items: [
              {
                name: 'checkout',
                trace_id: HEX_32,
                span_id: HEX_16,
                start_timestamp: NUMBER,
                end_timestamp: NUMBER,
                is_segment: true,
                status: 'ok',
                attributes: expect.objectContaining({
                  ...common,
                  'sentry.op': text('ui.action'),
                  'sentry.origin': text('manual'),
                  'sentry.segment.name': text('checkout'),
                  'sentry.segment.id': text(context.span_id),
                  'browser.name': expect.objectContaining({ type: 'string' }) as unknown,
                  'os.name': expect.objectContaining({ type: 'string' }) as unknown,
                }) as unknown,
              },
            ],
          },
        },
      ],
    });
    expect(logs).toEqual({
      header: base,
      items: [
        {
          header: {
            type: 'log',
            item_count: 1,
            content_type: 'application/vnd.sentry.items.log+json',
            length: NUMBER,
          },
          payload: {
            version: 2,
            ingest_settings: settings,
            items: [
              {
                timestamp: NUMBER,
                level: 'info',
                body: 'paid 3 items',
                trace_id: context.trace_id,
                severity_number: 9,
                attributes: {
                  ...common,
                  'sentry.message.template': text('paid %s items'),
                  'sentry.message.parameter.0': { value: 3, type: 'integer' },
                  'sentry.trace.parent_span_id': text(context.span_id),
                  'sentry.timestamp.sequence': { value: NUMBER, type: 'integer' },
                },
              },
            ],
          },
        },
      ],
    });
    expect(measured).toEqual({
      header: base,
      items: [
        {
          header: {
            type: 'trace_metric',
            item_count: 1,
            content_type: 'application/vnd.sentry.items.trace-metric+json',
            length: NUMBER,
          },
          payload: {
            version: 2,
            ingest_settings: settings,
            items: [
              {
                timestamp: NUMBER,
                ...context,
                name: 'cart.size',
                type: 'distribution',
                unit: 'item',
                value: 3,
                attributes: {
                  ...common,
                  'sentry.timestamp.sequence': { value: NUMBER, type: 'integer' },
                },
              },
            ],
          },
        },
      ],
    });
    const span = (spans?.items[0]?.payload['items'] as Json[])[0];
    expect(Math.abs((span?.['start_timestamp'] as number) * 1000 - Date.now())).toBeLessThan(5000);
  });

  it('links errors, feedback and check-ins to the active span', async () => {
    start({ tracesSampleRate: 1 });
    const spanId = startSpan({ name: 'pay' }, (span) => {
      captureException(new Error('declined'));
      captureFeedback({ message: 'it failed' });
      captureCheckIn({ monitorSlug: 'sync', status: 'ok' });
      return span.spanContext().spanId;
    });
    await flush();
    const traces = ['event', 'feedback', 'check_in'].map(
      (type) => (itemsOf(type)[0]?.['contexts'] as Json)['trace'],
    );
    expect(traces).toEqual(Array(3).fill({ trace_id: HEX_32, span_id: spanId }));
  });

  it('gives the spans started after an await to the root still running, unless told otherwise', async () => {
    const nest = async (): Promise<Json[]> => {
      await startSpan({ name: 'root' }, async () => {
        startSpan({ name: 'outer' }, () => {
          startSpan({ name: 'inner' }, () => undefined);
        });
        await new Promise((resolve) => setTimeout(resolve, 5));
        startSpan({ name: 'late' }, () => undefined);
      });
      expect(getActiveSpan()).toBeUndefined();
      await flush();
      return itemsOf('span');
    };
    const parents = (spans: Json[]): Record<string, unknown> => {
      const names = new Map(spans.map((span) => [span['span_id'], span['name']]));
      return Object.fromEntries(
        spans.map((span) => [String(span['name']), names.get(span['parent_span_id'])]),
      );
    };
    start({ tracesSampleRate: 1 });
    expect(parents(await nest())).toEqual({
      root: undefined,
      outer: 'root',
      inner: 'root',
      late: 'root',
    });
    sent = [];
    start({ tracesSampleRate: 1, parentSpanIsAlwaysRootSpan: false });
    expect(parents(await nest())).toMatchObject({ inner: 'outer', late: 'root' });
  });

  it('sends the attributes of every scope, the nearest winning', async () => {
    start();
    getGlobalScope().setAttributes({ app: 'shop', plan: 'free' });
    setAttributes({ plan: 'pro' });
    withScope((scope) => {
      scope.setAttribute('step', 2);
      logger.warn('slow');
    });
    await flush();
    expect(itemsOf('log')[0]?.['attributes']).toMatchObject({
      app: text('shop'),
      plan: text('pro'),
      step: { value: 2, type: 'integer' },
    });
  });

  it('sends what is held as the page hides', () => {
    start({ tracesSampleRate: 1 });
    startSpan({ name: 'last' }, () => undefined);
    logger.info('bye');
    metrics.count('visits');
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    state.mockRestore();
    expect(sent.map((envelope) => envelope.items[0]?.header['type'])).toEqual([
      'span',
      'log',
      'trace_metric',
    ]);
  });

  it('stops the spans alone when the server limits them, with either name of the header', async () => {
    start({ tracesSampleRate: 1 });
    answer = () => Response.json({}, { headers: { 'x-sentry-rate-limits': '60:span:key' } });
    startSpan({ name: 'one' }, () => undefined);
    await flush();
    startSpan({ name: 'two' }, () => undefined);
    logger.info('still here');
    captureMessage('and this');
    await flush();
    expect(itemsOf('span').map((span) => span['name'])).toEqual(['one']);
    expect([itemsOf('log').length, itemsOf('event').length]).toEqual([1, 1]);
  });

  it('does nothing before init nor after close', async () => {
    expect(startSpan({ name: 'off' }, () => 1)).toBe(1);
    logger.info('off');
    start({ tracesSampleRate: 1 });
    await close();
    startSpan({ name: 'off' }, () => undefined);
    metrics.count('off');
    await flush();
    expect(sent).toEqual([]);
    expect(traceHeadersFor(`${location.origin}/api`)).toEqual({});
  });
});

describe('the trace in the requests of the page', () => {
  const headersOf = (index: number, ...names: string[]): (string | null | undefined)[] =>
    names.map((name) => requests[index]?.headers.get(name));

  it('sends the active span, its decision and what the page knows, beside the baggage of the app', async () => {
    start({ tracesSampleRate: 1, propagateTraceparent: true });
    const ids = await startSpan({ name: 'load' }, async (span) => {
      const { traceId, spanId } = span.spanContext();
      await fetch('/api/orders', { headers: { baggage: 'vendor=1' } });
      await fetch('/api/own', { headers: { 'sentry-trace': 'mine' } });
      return { traceId, spanId };
    });
    expect(headersOf(0, 'sentry-trace', 'traceparent')).toEqual([
      `${ids.traceId}-${ids.spanId}-1`,
      `00-${ids.traceId}-${ids.spanId}-01`,
    ]);
    const [baggage] = headersOf(0, 'baggage');
    expect(baggage?.split(/, ?/)).toEqual([
      'vendor=1',
      `sentry-trace_id=${ids.traceId}`,
      'sentry-public_key=pek_browser',
      'sentry-release=shop%402.0.0',
      'sentry-environment=staging',
      'sentry-transaction=load',
      'sentry-sampled=true',
      expect.stringMatching(/^sentry-sample_rand=/) as unknown,
      'sentry-sample_rate=1',
    ]);
    expect(headersOf(1, 'sentry-trace', 'baggage')).toEqual(['mine', null]);
  });

  it('replaces the same-origin default with tracePropagationTargets, matched on the URL or the path', async () => {
    start({ tracePropagationTargets: ['BACKEND.test', /^\/api\//] });
    await fetch('https://backend.test/orders');
    await fetch('/api/orders');
    await fetch('/static/app.js');
    await fetch('https://other.test/api/orders');
    const carried = requests.map((request) => request.headers.has('sentry-trace'));
    expect(carried).toEqual([true, true, false, false]);
  });

  it('offers the headers to a client that sets them itself, and the trace it continues', () => {
    start({ tracesSampleRate: 1 });
    const own = `${location.origin}/api`;
    continueTrace({ sentryTrace: `${TRACE}-${PARENT}-1` }, () => {
      expect(getTraceData()['sentry-trace']).toMatch(new RegExp(`^${TRACE}-[0-9a-f]{16}-1$`));
      expect(traceHeadersFor(own)['sentry-trace']).toMatch(new RegExp(`^${TRACE}-`));
    });
    expect(traceHeadersFor('https://other.test/')).toEqual({});
    expect(traceHeadersFor(own, (name) => (name === 'sentry-trace' ? 'mine' : undefined))).toEqual(
      {},
    );
  });
});
