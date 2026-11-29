import type { AddressInfo } from 'node:net';
import express from 'express';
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
    expect(event?.request?.url).toMatch(
      /\/orders\/(slow|fast)\?page=2&access_token=%5BFiltered%5D$/,
    );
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
      url: 'http://api.test/boom?password=%5BFiltered%5D',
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
