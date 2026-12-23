/**
 * Tracing, logs and metrics of the Node SDK through its public API, as the fake ingest receives
 * them, and the trace as the servers called see it.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import express from 'express';
import Fastify from 'fastify';
import { Hono } from 'hono';
import { build } from 'tsdown';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startIngest, type FakeIngest } from '../test/ingest.js';
import * as Probara from './index.js';

type Json = Record<string, unknown>;

const HEX_16 = expect.stringMatching(/^[0-9a-f]{16}$/) as unknown;
const HEX_32 = expect.stringMatching(/^[0-9a-f]{32}$/) as unknown;
const NUMBER = expect.any(Number) as unknown;
const TRACE = '0123456789abcdef0123456789abcdef';
const PARENT = 'fedcba9876543210';
const BAGGAGE = `sentry-trace_id=${TRACE},sentry-public_key=theirs,sentry-sampled=true,sentry-sample_rate=0.5,sentry-sample_rand=0.25`;

let ingest: FakeIngest;
let upstream: {
  origin: string;
  seen: { url: string; headers: IncomingHttpHeaders }[];
  close(): void;
};

beforeEach(async () => {
  ingest = await startIngest();
  const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((request, response) => {
    seen.push({ url: request.url ?? '', headers: request.headers });
    response.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  upstream = {
    origin: `http://127.0.0.1:${String(port)}`,
    seen,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
});

afterEach(async () => {
  await Probara.close(1000);
  await ingest.close();
  upstream.close();
});

const init = (options: Partial<Probara.NodeOptions> = {}): void => {
  Probara.init({
    dsn: ingest.dsn,
    release: 'api@1.4.0',
    environment: 'staging',
    serverName: 'web-1',
    onUncaughtException: 'keep-alive',
    ...options,
  });
};

const envelopes = (): { header: Json; items: { header: Json; payload: Json }[] }[] =>
  ingest.received.map(({ header, items }) => ({
    header,
    items: items.map((item) => ({
      header: item.header,
      payload: JSON.parse(item.payload.toString('utf8')) as Json,
    })),
  }));

const itemsOf = (type: string): Json[] =>
  envelopes()
    .flatMap((envelope) => envelope.items)
    .filter((item) => item.header['type'] === type)
    .flatMap((item) => item.payload['items'] as Json[]);

const text = (value: unknown) => ({ value, type: 'string' });

describe('the telemetry of a server', () => {
  it('sends spans, logs and metrics in envelopes of their own, named by the server', async () => {
    init({ tracesSampleRate: 1 });
    Probara.setUser({ id: 'u-7', email: 'ada@example.com' });
    await Probara.startSpan({ name: 'import', op: 'job' }, async () => {
      await Promise.resolve();
      Probara.logger.info(Probara.logger.fmt`read ${2} rows`, { rows: [1, 2] });
      Probara.metrics.count('rows', 2, { attributes: { table: 'orders' } });
    });
    await Probara.flush();
    const sdk = expect.objectContaining({ name: 'probara.javascript.node' }) as unknown;
    const base = { sent_at: expect.any(String) as unknown, sdk };
    const common = {
      'sentry.sdk.name': text('probara.javascript.node'),
      'sentry.sdk.version': text(Probara.VERSION),
      'sentry.release': text('api@1.4.0'),
      'sentry.environment': text('staging'),
      'user.id': text('u-7'),
    };
    const received = new Map(
      envelopes().map((envelope) => [envelope.items[0]?.header['type'], envelope]),
    );
    expect(received.size).toBe(3);
    const [span] = itemsOf('span');
    const ids = { trace_id: span?.['trace_id'], span_id: span?.['span_id'] };
    expect(received.get('span')).toEqual({
      header: {
        ...base,
        trace: {
          trace_id: ids.trace_id,
          public_key: 'pek_test',
          release: 'api@1.4.0',
          environment: 'staging',
          transaction: 'import',
          sampled: 'true',
          sample_rand: expect.any(String) as unknown,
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
            items: [
              {
                name: 'import',
                trace_id: HEX_32,
                span_id: HEX_16,
                start_timestamp: NUMBER,
                end_timestamp: NUMBER,
                is_segment: true,
                status: 'ok',
                attributes: expect.objectContaining({
                  ...common,
                  'sentry.op': text('job'),
                  'sentry.segment.name': text('import'),
                  'process.runtime.name': text('node'),
                  'process.runtime.version': text(process.version),
                  'os.name': expect.objectContaining({ type: 'string' }) as unknown,
                }) as unknown,
              },
            ],
          },
        },
      ],
    });
    expect(received.get('log')).toEqual({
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
            items: [
              {
                timestamp: NUMBER,
                level: 'info',
                body: 'read 2 rows',
                trace_id: ids.trace_id,
                severity_number: 9,
                attributes: {
                  ...common,
                  'server.address': text('web-1'),
                  rows: { value: [1, 2], type: 'array' },
                  'sentry.message.template': text('read %s rows'),
                  'sentry.message.parameter.0': { value: 2, type: 'integer' },
                  'sentry.trace.parent_span_id': text(ids.span_id),
                  'sentry.timestamp.sequence': { value: NUMBER, type: 'integer' },
                },
              },
            ],
          },
        },
      ],
    });
    expect(received.get('trace_metric')).toEqual({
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
            items: [
              {
                timestamp: NUMBER,
                ...ids,
                name: 'rows',
                type: 'counter',
                value: 2,
                attributes: {
                  ...common,
                  'server.address': text('web-1'),
                  table: text('orders'),
                  'sentry.timestamp.sequence': { value: NUMBER, type: 'integer' },
                },
              },
            ],
          },
        },
      ],
    });
  });

  it('keeps the spans of concurrent work apart, each job in a trace of its own with its errors', async () => {
    init({ tracesSampleRate: 1 });
    await Promise.all(
      ['a', 'b'].map((name) =>
        Probara.startSpan({ name }, async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          await Probara.startSpan({ name: `${name} step` }, async () => {
            await Promise.resolve();
            Probara.captureException(new Error(name));
          });
        }),
      ),
    );
    await Probara.flush();
    const byName = new Map(itemsOf('span').map((span) => [span['name'], span]));
    for (const name of ['a', 'b']) {
      const step = byName.get(`${name} step`);
      expect(step?.['parent_span_id']).toBe(byName.get(name)?.['span_id']);
      const event = ingest.events().find((one) => one.exception?.values[0]?.value === name);
      expect(event?.contexts?.['trace']).toEqual({
        trace_id: step?.['trace_id'],
        span_id: step?.['span_id'],
        parent_span_id: step?.['parent_span_id'],
      });
    }
    expect(byName.get('a')?.['trace_id']).not.toBe(byName.get('b')?.['trace_id']);
  });

  it('keeps what is set inside a span for the rest of its request', async () => {
    init({ tracesSampleRate: 1 });
    Probara.startSpan({ name: 'login' }, () => {
      Probara.setTag('plan', 'pro');
      Probara.setAttribute('plan', 'pro');
    });
    Probara.captureMessage('later');
    Probara.logger.info('later');
    await Probara.flush();
    expect(ingest.events()[0]?.tags).toEqual({ plan: 'pro' });
    expect(itemsOf('log')[0]?.['attributes']).toMatchObject({ plan: text('pro') });
  });

  it('stops the logs alone when the server limits them', async () => {
    init();
    ingest.answer(() => ({ status: 429, headers: { 'x-sentry-rate-limits': '60:log_item:key' } }));
    Probara.logger.info('one');
    await Probara.flush();
    Probara.logger.info('two');
    Probara.metrics.count('orders');
    Probara.captureMessage('still sent');
    await Probara.flush();
    expect(itemsOf('log').map((log) => log['body'])).toEqual(['one']);
    expect(itemsOf('trace_metric')).toHaveLength(1);
    expect(ingest.events()).toHaveLength(1);
  });
});

describe('the trace of a request', () => {
  const headers = { 'sentry-trace': `${TRACE}-${PARENT}-1`, baggage: BAGGAGE };
  const work = (framework: string): void => {
    Probara.startSpan({ name: 'handler' }, () => undefined);
    Probara.captureMessage(`handled by ${framework}`);
    Probara.logger.info('handled');
  };

  it('continues the caller in Express, Hono and Fastify: spans, errors, logs and the header', async () => {
    init({ tracesSampleRate: 0 });
    const app = express();
    app.use(Probara.probaraRequestHandler());
    app.get('/', (_request, response) => {
      work('express');
      response.end();
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    await fetch(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`, { headers });
    server.close();
    const hono = new Hono();
    hono.use(Probara.probaraHono());
    hono.get('/', (context) => {
      work('hono');
      return context.text('ok');
    });
    await hono.request('http://api.test/', { headers });
    const fastify = Fastify();
    await fastify.register(Probara.probaraFastify);
    fastify.get('/', () => {
      work('fastify');
      return 'ok';
    });
    await fastify.inject({ method: 'GET', url: '/', headers });
    await fastify.close();
    await Probara.flush();
    const linked = { trace_id: TRACE, parent_span_id: PARENT };
    const spans = itemsOf('span');
    expect(spans.filter((span) => span['is_segment'] === true)).toMatchObject(
      Array(3).fill(linked),
    );
    const route = spans.find((span) => span['name'] === '/');
    expect(
      spans.find((span) => span['name'] === 'handler' && span['is_segment'] !== true),
    ).toMatchObject({ trace_id: TRACE, parent_span_id: route?.['span_id'] });
    const events = ingest.events().map((event) => event.contexts?.['trace']);
    expect(events).toMatchObject([
      { trace_id: TRACE, span_id: route?.['span_id'] },
      linked,
      linked,
    ]);
    expect(itemsOf('log').map((log) => log['trace_id'])).toEqual([TRACE, TRACE, TRACE]);
    const sentHeader = envelopes().find((one) => one.items[0]?.header['type'] === 'span')?.header;
    expect(sentHeader?.['trace']).toEqual({
      trace_id: TRACE,
      public_key: 'theirs',
      sampled: 'true',
      sample_rate: '0.5',
      sample_rand: '0.25',
    });
  });

  it('is passed on by fetch: the span of the request, or the trace alone without tracing', async () => {
    init({ tracesSampleRate: 1, propagateTraceparent: true });
    const span = await Probara.startSpan({ name: 'sync' }, async (active) => {
      await fetch(`${upstream.origin}/one`, { headers: { baggage: 'vendor=1' } });
      await fetch(new Request(`${upstream.origin}/two`, { headers: { 'x-own': 'kept' } }));
      await fetch(`${upstream.origin}/three`, { headers: { 'sentry-trace': 'mine' } });
      return active.spanContext();
    });
    const [one, two, three] = upstream.seen.map((request) => request.headers);
    await Probara.flush();
    const requests = itemsOf('span').filter((sent) => sent['parent_span_id'] === span.spanId);
    const [own, second] = requests.map((sent) => `${span.traceId}-${String(sent['span_id'])}-1`);
    expect([one?.['sentry-trace'], two?.['sentry-trace'], three?.['sentry-trace']]).toEqual([
      own,
      second,
      'mine',
    ]);
    expect(one?.['traceparent']).toBe(`00-${String(own).slice(0, -2)}-01`);
    expect(one?.['baggage']).toMatch(/^vendor=1, ?sentry-trace_id=/);
    expect(two?.['x-own']).toBe('kept');
    expect(three?.['baggage']).toBeUndefined();

    init();
    await fetch(`${upstream.origin}/off`);
    expect(upstream.seen.at(-1)?.headers['sentry-trace']).toMatch(/^[0-9a-f]{32}-[0-9a-f]{16}$/);
  });

  it('goes only to tracePropagationTargets when given, never to the ingest nor when suppressed', async () => {
    init({ tracesSampleRate: 1, tracePropagationTargets: ['/API/'] });
    await fetch(`${upstream.origin}/api/orders`);
    await fetch(`${upstream.origin}/other`);
    await Probara.suppressTracing(() => fetch(`${upstream.origin}/api/quiet`));
    Probara.captureMessage('x');
    await Probara.flush();
    expect(upstream.seen.map((request) => 'sentry-trace' in request.headers)).toEqual([
      true,
      false,
      false,
    ]);
    expect(ingest.received[0]?.headers).not.toHaveProperty('sentry-trace');
  });
});

describe('dataCollection', () => {
  const requestWith = async (options: Partial<Probara.NodeOptions>) => {
    init(options);
    const app = new Hono();
    app.use(Probara.probaraHono());
    app.post('/', () => {
      throw new Error('broke');
    });
    app.onError((_error, context) => context.text('handled', 500));
    await app.request('http://api.test/?page=2&token=abc&sort=asc', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tenant': 'acme',
        'x-plan': 'pro',
        cookie: 'theme=dark; sid=1',
        'x-real-ip': '10.0.0.1',
      },
      body: '{"sku":"A-1"}',
    });
    await Probara.flush();
    return ingest.events().at(-1)?.request;
  };

  it('collects nothing personal by default', async () => {
    const request = await requestWith({});
    expect(request).toMatchObject({ query_string: 'page=2&token=%5BFiltered%5D&sort=asc' });
    expect(request?.headers).toEqual({
      'content-type': 'application/json',
      'x-tenant': 'acme',
      'x-plan': 'pro',
    });
  });

  it('follows its lists, and collects no body that httpBodies leaves out', async () => {
    const request = await requestWith({
      dataCollection: {
        userInfo: true,
        cookies: { allow: ['theme'] },
        httpHeaders: { request: { deny: ['tenant'] } },
        urlQueryParams: { allow: ['page', 'token'] },
        httpBodies: ['outgoingRequest'],
      },
    });
    expect(request?.query_string).toBe('page=2&token=%5BFiltered%5D&sort=%5BFiltered%5D');
    expect(request?.headers).toEqual({
      'content-type': 'application/json',
      'x-tenant': '[Filtered]',
      'x-plan': 'pro',
      'x-real-ip': '10.0.0.1',
      cookie: 'theme=dark; sid=[Filtered]',
    });
    expect(request).not.toHaveProperty('data');
  });

  it('leaves out what is off', async () => {
    const request = await requestWith({
      dataCollection: { httpHeaders: false, urlQueryParams: false },
    });
    expect(request).not.toHaveProperty('query_string');
    expect(request?.headers).toEqual({});
  });

  it('sends as many source lines as frameContextLines says', async () => {
    init({ dataCollection: { frameContextLines: 1 } });
    Probara.captureException(new Error('here'));
    await Probara.flush();
    const frame = ingest
      .events()[0]
      ?.exception?.values[0]?.stacktrace?.frames.findLast((one) => one.context_line !== undefined);
    expect([frame?.pre_context?.length, frame?.post_context?.length]).toEqual([1, 1]);
  });
});

describe('a process that ends', () => {
  it('sends what is held without waiting for the timers, nor staying alive for them', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'probara-node-telemetry-'));
    try {
      await build({
        config: false,
        cwd: scratch,
        entry: { sdk: join(dirname(fileURLToPath(import.meta.url)), 'index.ts') },
        format: 'esm',
        platform: 'node',
        outDir: scratch,
        clean: false,
        dts: false,
        logLevel: 'silent',
        deps: { alwaysBundle: ['@probara/error-core'] },
      });
      writeFileSync(
        join(scratch, 'app.mjs'),
        `import { init, logger, metrics, startSpan } from './sdk.mjs';
init({ dsn: ${JSON.stringify(ingest.dsn)}, tracesSampleRate: 1 });
startSpan({ name: 'script' }, () => logger.info('done'));
metrics.count('runs');`,
      );
      const started = Date.now();
      await promisify(execFile)(process.execPath, [join(scratch, 'app.mjs')]);
      expect(Date.now() - started).toBeLessThan(4000);
      expect([
        itemsOf('span').length,
        itemsOf('log').length,
        itemsOf('trace_metric').length,
      ]).toEqual([1, 1, 1]);
      expect(itemsOf('log')[0]?.['attributes']).toMatchObject({
        'server.address': text(hostname()),
      });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 30_000);
});
