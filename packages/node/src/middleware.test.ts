import type { AddressInfo } from 'node:net';
import express from 'express';
import Fastify, { type FastifyInstance } from 'fastify';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startIngest, type FakeIngest } from '../test/ingest.js';
import * as Probara from './index.js';

let ingest: FakeIngest;

beforeEach(async () => {
  ingest = await startIngest();
  Probara.init({ dsn: ingest.dsn, onUncaughtException: 'keep-alive' });
});

afterEach(async () => {
  await Probara.close(1000);
  await ingest.close();
});

const SECRET_HEADERS = {
  authorization: 'Bearer abc',
  cookie: 'sid=1',
  'x-api-key': 'k-1',
  'x-forwarded-for': '203.0.113.9',
  'x-request-id': 'req-7',
};

async function withServer(app: express.Express, run: (origin: string) => Promise<void>) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${String(port)}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('the Express middleware', () => {
  function app() {
    const out = express();
    out.use(Probara.probaraRequestHandler());
    out.get('/orders/:id', async (request, response) => {
      Probara.setTag('order', request.params.id);
      await new Promise((resolve) => setTimeout(resolve, request.params.id === 'slow' ? 30 : 1));
      throw new Error(`order ${request.params.id} broke`);
      response.end();
    });
    out.get('/missing', () => {
      throw Object.assign(new Error('not here'), { status: 404 });
    });
    out.use(Probara.probaraErrorHandler());
    return out;
  }

  it('captures errors of each request with its own scope and a scrubbed request, and passes them on', async () => {
    await withServer(app(), async (origin) => {
      const responses = await Promise.all(
        ['slow', 'fast'].map((id) =>
          fetch(`${origin}/orders/${id}?page=2&access_token=t0k`, { headers: SECRET_HEADERS }),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual([500, 500]);
    });
    await Probara.flush(2000);
    const events = ingest.events();
    expect(
      events.map((event) => [event.exception?.values.at(-1)?.value, event.tags?.['order']]).sort(),
    ).toEqual([
      ['order fast broke', 'fast'],
      ['order slow broke', 'slow'],
    ]);
    const event = events[0];
    expect(event?.exception?.values.at(-1)?.mechanism).toEqual({ type: 'express', handled: false });
    expect(event?.request?.method).toBe('GET');
    expect(event?.request?.url).toMatch(/\/orders\/(slow|fast)$/);
    expect(event?.request?.query_string).toBe('page=2&access_token=%5BFiltered%5D');
    expect(event?.request?.headers?.['x-request-id']).toBe('req-7');
    for (const name of ['authorization', 'cookie', 'x-api-key', 'x-forwarded-for']) {
      expect(event?.request?.headers?.[name]).toBeUndefined();
    }
  });

  it('passes errors below 500 on without capturing them', async () => {
    await withServer(app(), async (origin) => {
      expect((await fetch(`${origin}/missing`)).status).toBe(404);
    });
    await Probara.flush(2000);
    expect(ingest.events()).toEqual([]);
  });
});

describe('the Hono middleware', () => {
  function app() {
    const out = new Hono();
    out.use(Probara.probaraHono());
    out.get('/boom', (c) => {
      Probara.setTag('route', c.req.path);
      throw new Error('hono broke');
    });
    out.get('/denied', () => {
      throw new HTTPException(401, { message: 'no' });
    });
    out.onError((error, c) =>
      c.text('handled', error instanceof HTTPException ? error.status : 500),
    );
    return out;
  }

  it('captures thrown errors with the request, and leaves the response to onError', async () => {
    const response = await app().request('http://api.test/boom?password=p4ss', {
      headers: SECRET_HEADERS,
    });
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('handled');
    await Probara.flush(2000);
    const [event] = ingest.events();
    expect(event?.exception?.values.at(-1)).toMatchObject({
      value: 'hono broke',
      mechanism: { type: 'hono', handled: false },
    });
    expect(event?.tags).toEqual({ route: '/boom' });
    expect(event?.request).toEqual({
      method: 'GET',
      url: 'http://api.test/boom',
      query_string: 'password=%5BFiltered%5D',
      headers: { 'x-request-id': 'req-7' },
    });
  });

  it('never captures HTTP exceptions below 500', async () => {
    expect((await app().request('http://api.test/denied')).status).toBe(401);
    await Probara.flush(2000);
    expect(ingest.events()).toEqual([]);
  });
});

describe('the test context header of a Probara reporter', () => {
  const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
  const KEY = 'e2e/cart.spec.ts > Cart > pays; with 100% card';
  const HEADER = `run_ulid=${ULID};automation_key=${encodeURIComponent(KEY)}`;

  function expressApp() {
    const out = express();
    out.use(Probara.probaraRequestHandler());
    out.get('/boom', () => {
      throw new Error('express broke');
    });
    out.use(Probara.probaraErrorHandler());
    return out;
  }

  function honoApp() {
    const out = new Hono();
    out.use(Probara.probaraHono());
    out.get('/boom', () => {
      throw new Error('hono broke');
    });
    out.onError((_error, c) => c.text('handled', 500));
    return out;
  }

  const testContexts = () =>
    ingest
      .events()
      .map((event) => [event.exception?.values.at(-1)?.value, event.contexts?.['probara_test']]);

  it('attaches contexts.probara_test to the errors of an Express request carrying it', async () => {
    await withServer(expressApp(), async (origin) => {
      await fetch(`${origin}/boom`, { headers: { 'probara-test-context': HEADER } });
    });
    await Probara.flush(2000);
    expect(testContexts()).toEqual([['express broke', { run_ulid: ULID, automation_key: KEY }]]);
  });

  it('attaches contexts.probara_test to the errors of a Hono request carrying it', async () => {
    await honoApp().request('http://api.test/boom', {
      headers: { 'probara-test-context': HEADER },
    });
    await Probara.flush(2000);
    expect(testContexts()).toEqual([['hono broke', { run_ulid: ULID, automation_key: KEY }]]);
  });

  it('ignores a malformed header', async () => {
    await withServer(expressApp(), async (origin) => {
      await fetch(`${origin}/boom`, {
        headers: { 'probara-test-context': 'run_ulid=nope;automation_key=x' },
      });
    });
    await honoApp().request('http://api.test/boom', {
      headers: { 'probara-test-context': `run_ulid=${ULID}` },
    });
    await Probara.flush(2000);
    expect(testContexts()).toEqual([
      ['express broke', undefined],
      ['hono broke', undefined],
    ]);
  });
});

describe('request sessions', () => {
  type Aggregate = Record<string, unknown>;
  const sessionItems = () =>
    ingest.received.flatMap((entry) =>
      entry.items
        .filter((item) => item.header['type'] === 'sessions')
        .map(
          (item) =>
            JSON.parse(item.payload.toString('utf8')) as {
              aggregates: Aggregate[];
              attrs: Record<string, unknown>;
            },
        ),
    );
  const totals = () =>
    sessionItems()
      .flatMap((item) => item.aggregates)
      .reduce<Record<string, number>>((sum, bucket) => {
        for (const key of ['exited', 'errored', 'crashed', 'abnormal']) {
          sum[key] = (sum[key] ?? 0) + Number(bucket[key]);
        }
        return sum;
      }, {});

  function expressApp() {
    const out = express();
    out.use(Probara.probaraRequestHandler());
    out.get('/ok', (_request, response) => {
      response.send('ok');
    });
    out.get('/handled', (_request, response) => {
      Probara.setUser({ id: 'u-9' });
      Probara.captureException(new Error('caught and answered'));
      response.send('ok');
    });
    out.get('/crash', () => {
      throw new Error('escaped');
    });
    out.use(Probara.probaraErrorHandler());
    return out;
  }

  async function hit(paths: string[]) {
    await withServer(expressApp(), async (origin) => {
      for (const path of paths) await (await fetch(`${origin}${path}`)).text();
    });
  }

  it('counts each Express request in a per-minute aggregate: exited, errored, crashed', async () => {
    Probara.init({
      dsn: ingest.dsn,
      release: 'api@1.0.0',
      environment: 'production',
      onUncaughtException: 'keep-alive',
    });
    await hit(['/ok', '/ok', '/handled', '/crash']);
    await Probara.flush(2000);
    const [item, ...rest] = sessionItems();
    expect(rest).toEqual([]);
    expect(item?.attrs).toEqual({ release: 'api@1.0.0', environment: 'production' });
    expect(totals()).toEqual({ exited: 2, errored: 1, crashed: 1, abnormal: 0 });
    for (const bucket of item?.aggregates ?? []) {
      expect(String(bucket['started'])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/);
    }
    expect(item?.aggregates.find((bucket) => bucket['did'] === 'u-9')).toMatchObject({
      errored: 1,
    });
  });

  it('counts a Hono request whose error escaped as crashed, and sends what is left on close', async () => {
    Probara.init({ dsn: ingest.dsn, release: 'api@1.0.0', onUncaughtException: 'keep-alive' });
    const app = new Hono();
    app.use(Probara.probaraHono());
    app.get('/fine', (c) => c.text('fine'));
    app.get('/boom', () => {
      throw new Error('hono broke');
    });
    app.onError((_error, c) => c.text('handled', 500));
    await app.request('http://api.test/fine');
    await app.request('http://api.test/boom');
    await Probara.close(2000);
    expect(totals()).toEqual({ exited: 1, errored: 0, crashed: 1, abnormal: 0 });
    expect(sessionItems()[0]?.attrs).toMatchObject({ release: 'api@1.0.0' });
  });

  it('sends no sessions when autoSessionTracking is false', async () => {
    Probara.init({
      dsn: ingest.dsn,
      release: 'api@1.0.0',
      autoSessionTracking: false,
      onUncaughtException: 'keep-alive',
    });
    await hit(['/ok', '/crash']);
    await Probara.flush(2000);
    expect(sessionItems()).toEqual([]);
    expect(ingest.events()).toHaveLength(1);
  });

  it('sends no sessions without a release', async () => {
    await hit(['/ok', '/crash']);
    await Probara.flush(2000);
    expect(sessionItems()).toEqual([]);
    expect(ingest.events()).toHaveLength(1);
  });
});

describe('the replay of the browser that made the request', () => {
  const REPLAY_ID = '0123456789abcdef0123456789abcdef';

  function expressApp() {
    const out = express();
    out.use((_request, response, next) => {
      response.setHeader('access-control-expose-headers', 'x-request-id');
      next();
    });
    out.use(Probara.probaraRequestHandler());
    out.get('/boom', () => {
      throw new Error('express broke');
    });
    out.get('/twice', (_request, response) => {
      Probara.captureException(new Error('first'));
      Probara.captureException(new Error('second'));
      response.send('ok');
    });
    out.get('/late', (_request, response) => {
      response.send('sent');
      Probara.captureException(new Error('after the headers'));
    });
    out.use(Probara.probaraErrorHandler());
    return out;
  }

  const replayContexts = () =>
    ingest
      .events()
      .map((event) => [event.exception?.values.at(-1)?.value, event.contexts?.['replay']]);

  it('Express: stores the replay id on the event and answers with the id of the event sent', async () => {
    let response: Response | undefined;
    await withServer(expressApp(), async (origin) => {
      response = await fetch(`${origin}/boom`, { headers: { 'probara-replay-id': REPLAY_ID } });
    });
    await Probara.flush(2000);
    const [event] = ingest.events();
    expect(event?.contexts?.['replay']).toEqual({ replay_id: REPLAY_ID });
    expect(response?.status).toBe(500);
    expect(response?.headers.get('probara-replay-event')).toBe(event?.event_id);
    expect(response?.headers.get('access-control-expose-headers')).toBe(
      'x-request-id, probara-replay-event',
    );
  });

  it('Express: names only the first event sent, and none once the headers left', async () => {
    const answers: (string | null)[] = [];
    await withServer(expressApp(), async (origin) => {
      for (const path of ['/twice', '/late']) {
        const response = await fetch(`${origin}${path}`, {
          headers: { 'probara-replay-id': REPLAY_ID },
        });
        answers.push(response.headers.get('probara-replay-event'));
        await response.text();
      }
    });
    await Probara.flush(2000);
    const [first] = ingest.events();
    expect(first?.exception?.values.at(-1)?.value).toBe('first');
    expect(answers).toEqual([first?.event_id, null]);
    expect(replayContexts()).toEqual([
      ['first', { replay_id: REPLAY_ID }],
      ['second', { replay_id: REPLAY_ID }],
      ['after the headers', { replay_id: REPLAY_ID }],
    ]);
  });

  it('Express: no answer without a valid replay id, nor for an event beforeSend dropped', async () => {
    const answers: (string | null)[] = [];
    const hit = async (path: string, headers: Record<string, string>) => {
      await withServer(expressApp(), async (origin) => {
        const response = await fetch(`${origin}${path}`, { headers });
        answers.push(response.headers.get('probara-replay-event'));
      });
    };
    await hit('/boom', {});
    await hit('/twice', { 'probara-replay-id': REPLAY_ID.toUpperCase() });
    await Probara.flush(2000);
    Probara.init({ dsn: ingest.dsn, onUncaughtException: 'keep-alive', beforeSend: () => null });
    await hit('/boom', { 'probara-replay-id': REPLAY_ID });
    await Probara.flush(2000);
    expect(answers).toEqual([null, null, null]);
    expect(replayContexts()).toEqual([
      ['express broke', undefined],
      ['first', undefined],
      ['second', undefined],
    ]);
  });

  it('Hono: stores the replay id on the event and answers with the id of the event sent', async () => {
    const app = new Hono();
    app.use(Probara.probaraHono());
    app.get('/boom', () => {
      throw new Error('hono broke');
    });
    app.get('/fine', (c) => c.text('fine'));
    app.onError((_error, c) => c.text('handled', 500));
    const response = await app.request('http://api.test/boom', {
      headers: { 'probara-replay-id': REPLAY_ID },
    });
    const fine = await app.request('http://api.test/fine', {
      headers: { 'probara-replay-id': REPLAY_ID },
    });
    const without = await app.request('http://api.test/boom');
    await Probara.flush(2000);
    const [event] = ingest.events();
    expect(event?.contexts?.['replay']).toEqual({ replay_id: REPLAY_ID });
    expect(response.status).toBe(500);
    expect(response.headers.get('probara-replay-event')).toBe(event?.event_id);
    expect(response.headers.get('access-control-expose-headers')).toBe('probara-replay-event');
    expect(fine.headers.get('probara-replay-event')).toBeNull();
    expect(without.headers.get('probara-replay-event')).toBeNull();
  });
});

describe('the Fastify plugin', () => {
  const REPLAY_ID = 'fedcba9876543210fedcba9876543210';

  async function withFastify(
    setUp: (app: FastifyInstance) => void,
    run: (origin: string) => Promise<void>,
  ) {
    const app = Fastify();
    await app.register(Probara.probaraFastify);
    setUp(app);
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      await run(origin);
    } finally {
      await app.close();
    }
  }

  function arrivingLater(text: string): ReadableStream<Uint8Array> {
    return new ReadableStream({
      async start(controller) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    });
  }

  function routes(app: FastifyInstance) {
    app.post('/orders', async (request) => {
      const { id } = request.body as { id: string };
      Probara.setTag('order', id);
      await new Promise((resolve) => setTimeout(resolve, id === 'slow' ? 30 : 1));
      throw new Error(`order ${id} broke`);
    });
    app.get('/missing', () => {
      throw Object.assign(new Error('not here'), { statusCode: 404 });
    });
    app.get('/ok', () => 'ok');
    app.get('/raw', (_request, reply) => {
      reply.hijack();
      Probara.captureException(new Error('raw broke'));
      reply.raw.writeHead(200, { 'content-type': 'text/plain' });
      reply.raw.end('raw');
    });
  }

  it('runs each request in its own scope across body parsing, and sends errors without a status or with a 5xx one', async () => {
    const statuses: number[] = [];
    await withFastify(routes, async (origin) => {
      const responses = await Promise.all(
        ['slow', 'fast'].map((id) =>
          fetch(`${origin}/orders?access_token=t0k`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer abc' },
            body: arrivingLater(JSON.stringify({ id })),
            duplex: 'half',
          }),
        ),
      );
      statuses.push(...responses.map((response) => response.status));
      statuses.push((await fetch(`${origin}/missing`)).status);
    });
    await Probara.flush(2000);
    expect(statuses).toEqual([500, 500, 404]);
    const events = ingest.events();
    expect(
      events.map((event) => [event.exception?.values.at(-1)?.value, event.tags?.['order']]).sort(),
    ).toEqual([
      ['order fast broke', 'fast'],
      ['order slow broke', 'slow'],
    ]);
    expect(events[0]?.exception?.values.at(-1)?.mechanism).toEqual({
      type: 'fastify',
      handled: false,
    });
    expect(events[0]?.request?.method).toBe('POST');
    expect(events[0]?.request?.url).toMatch(/\/orders$/);
    expect(events[0]?.request?.query_string).toBe('access_token=%5BFiltered%5D');
    expect(events[0]?.request?.headers?.['authorization']).toBeUndefined();
  });

  it('stores the replay id on the event and answers with the id of the event sent, hijacked replies included', async () => {
    const answers: (string | null)[] = [];
    const exposed: (string | null)[] = [];
    await withFastify(
      (app) => {
        app.addHook('onRequest', (_request, reply, done) => {
          void reply.header('access-control-expose-headers', 'x-request-id');
          done();
        });
        routes(app);
      },
      async (origin) => {
        for (const [path, init] of [
          [
            '/orders',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'probara-replay-id': REPLAY_ID },
              body: JSON.stringify({ id: 'linked' }),
            },
          ],
          ['/raw', { headers: { 'probara-replay-id': REPLAY_ID } }],
          ['/ok', { headers: { 'probara-replay-id': REPLAY_ID } }],
        ] as const) {
          const response = await fetch(`${origin}${path}`, init);
          answers.push(response.headers.get('probara-replay-event'));
          exposed.push(response.headers.get('access-control-expose-headers'));
          await response.text();
        }
      },
    );
    await Probara.flush(2000);
    const events = ingest.events();
    expect(events.map((event) => event.contexts?.['replay'])).toEqual([
      { replay_id: REPLAY_ID },
      { replay_id: REPLAY_ID },
    ]);
    expect(answers).toEqual([events[0]?.event_id, events[1]?.event_id, null]);
    expect(exposed).toEqual([
      'x-request-id, probara-replay-event',
      'probara-replay-event',
      'x-request-id',
    ]);
  });

  it('counts each request as a session, as the Express middleware does', async () => {
    Probara.init({ dsn: ingest.dsn, release: 'api@1.0.0', onUncaughtException: 'keep-alive' });
    await withFastify(routes, async (origin) => {
      await (await fetch(`${origin}/ok`)).text();
      await (
        await fetch(`${origin}/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'crash' }),
        })
      ).text();
    });
    await Probara.flush(2000);
    const totals = ingest.received
      .flatMap((entry) => entry.items.filter((item) => item.header['type'] === 'sessions'))
      .flatMap(
        (item) =>
          (JSON.parse(item.payload.toString('utf8')) as { aggregates: Record<string, number>[] })
            .aggregates,
      )
      .reduce<Record<string, number>>((sum, bucket) => {
        for (const key of ['exited', 'errored', 'crashed'])
          sum[key] = (sum[key] ?? 0) + (bucket[key] ?? 0);
        return sum;
      }, {});
    expect(totals).toEqual({ exited: 1, errored: 0, crashed: 1 });
  });
});

describe('the trace of a browser request', () => {
  const TRACE = '0123456789abcdef0123456789abcdef';
  const SPAN = 'fedcba9876543210';
  const HEADER = `${TRACE}-${SPAN}`;

  function expressApp() {
    const out = express();
    out.use(Probara.probaraRequestHandler());
    out.get('/boom', () => {
      throw new Error('express broke');
    });
    out.use(Probara.probaraErrorHandler());
    return out;
  }

  function honoApp() {
    const out = new Hono();
    out.use(Probara.probaraHono());
    out.get('/boom', () => {
      throw new Error('hono broke');
    });
    out.onError((_error, c) => c.text('handled', 500));
    return out;
  }

  async function fastifyApp(): Promise<FastifyInstance> {
    const out = Fastify();
    await out.register(Probara.probaraFastify);
    out.get('/boom', () => {
      throw new Error('fastify broke');
    });
    await out.ready();
    return out;
  }

  const traces = (): Record<string, unknown> =>
    Object.fromEntries(
      ingest
        .events()
        .map((event): [string, unknown] => [
          event.exception?.values.at(-1)?.value ?? '',
          event.contexts?.['trace'],
        ]),
    );

  it('continues the probara-trace of the request with a new span, in Express, Hono and Fastify', async () => {
    await withServer(expressApp(), async (origin) => {
      await fetch(`${origin}/boom`, { headers: { 'probara-trace': HEADER } });
    });
    await honoApp().request('http://api.test/boom', { headers: { 'probara-trace': HEADER } });
    const fastify = await fastifyApp();
    await fastify.inject({ method: 'GET', url: '/boom', headers: { 'probara-trace': HEADER } });
    await fastify.close();
    await Probara.flush(2000);
    const continued = {
      trace_id: TRACE,
      parent_span_id: SPAN,
      span_id: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
    };
    expect(traces()).toEqual({
      'express broke': continued,
      'hono broke': continued,
      'fastify broke': continued,
    });
  });

  it('starts a new trace per request without a valid header', async () => {
    await withServer(expressApp(), async (origin) => {
      await fetch(`${origin}/boom`, { headers: { 'probara-trace': 'not-a-trace' } });
    });
    await honoApp().request('http://api.test/boom');
    await Probara.flush(2000);
    const [first, second] = ingest.events().map((event) => event.contexts?.['trace']);
    expect(first).toEqual({
      trace_id: expect.stringMatching(/^[0-9a-f]{32}$/) as unknown,
      span_id: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
    });
    expect(second?.['trace_id']).not.toBe(first?.['trace_id']);
  });
});

describe('the route and request data of server errors', () => {
  const ORDER = { card: { last4: '4242' }, password: 'hunter2', items: [{ sku: 'A-1', qty: 2 }] };
  const EXPECTED_DATA = {
    card: { last4: '4242' },
    password: '[Filtered]',
    items: [{ sku: 'A-1', qty: 2 }],
  };

  it('names an Express error by its route, with the query string and body apart from the URL', async () => {
    const app = express();
    app.use(Probara.probaraRequestHandler());
    const orders = express.Router();
    orders.post('/:id/pay', express.json(), () => {
      throw new Error('payment broke');
    });
    app.use('/orders', orders);
    app.use(Probara.probaraErrorHandler());
    await withServer(app, async (origin) => {
      await fetch(`${origin}/orders/o-77/pay?coupon=SPRING&token=t0k`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ORDER),
      });
    });
    await Probara.flush(2000);
    const [event] = ingest.events();
    expect(event?.transaction).toBe('POST /orders/:id/pay');
    expect(event?.request).toMatchObject({
      method: 'POST',
      url: expect.stringMatching(/\/orders\/o-77\/pay$/) as unknown,
      query_string: 'coupon=SPRING&token=%5BFiltered%5D',
      data: EXPECTED_DATA,
    });
  });

  it('names a Hono error by its route, with the body the handler read', async () => {
    const app = new Hono();
    app.use(Probara.probaraHono());
    app.post('/orders/:id/pay', async (c) => {
      await c.req.json();
      throw new Error('payment broke');
    });
    app.onError((_error, c) => c.text('handled', 500));
    await app.request('http://api.test/orders/o-77/pay?coupon=SPRING', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ORDER),
    });
    await Probara.flush(2000);
    const [event] = ingest.events();
    expect(event?.transaction).toBe('POST /orders/:id/pay');
    expect(event?.request).toMatchObject({
      url: 'http://api.test/orders/o-77/pay',
      query_string: 'coupon=SPRING',
      data: EXPECTED_DATA,
    });
  });

  it('names a Fastify error by its route, also for errors the handler captures itself', async () => {
    const fastify = Fastify();
    await fastify.register(Probara.probaraFastify);
    fastify.post('/orders/:id/pay', () => {
      Probara.captureMessage('paying');
      throw new Error('payment broke');
    });
    await fastify.inject({
      method: 'POST',
      url: '/orders/o-77/pay?coupon=SPRING',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(ORDER),
    });
    await fastify.close();
    await Probara.flush(2000);
    const events = ingest.events();
    expect(events.map((event) => event.transaction)).toEqual([
      'POST /orders/:id/pay',
      'POST /orders/:id/pay',
    ]);
    expect(events[1]?.request).toMatchObject({
      query_string: 'coupon=SPRING',
      data: EXPECTED_DATA,
    });
  });

  it('sends no body with maxRequestBodySize none, and cuts one over the size given', async () => {
    const app = new Hono();
    app.use(Probara.probaraHono());
    app.post('/notes', async (c) => {
      await c.req.text();
      throw new Error('note broke');
    });
    app.onError((_error, c) => c.text('handled', 500));
    const send = (body: string) => app.request('http://api.test/notes', { method: 'POST', body });
    Probara.init({
      dsn: ingest.dsn,
      onUncaughtException: 'keep-alive',
      maxRequestBodySize: 'none',
    });
    await send('short note');
    await Probara.flush(2000);
    Probara.init({
      dsn: ingest.dsn,
      onUncaughtException: 'keep-alive',
      maxRequestBodySize: 'small',
    });
    await send('x'.repeat(5000));
    await Probara.flush(2000);
    const [none, small] = ingest.events();
    expect(none?.request?.data).toBeUndefined();
    expect(small?.request?.data).toBe('x'.repeat(1000));
  });
});
