/**
 * The spans of a server and of the requests it makes, over real sockets: what the ingest receives
 * and the headers the next service gets.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, get, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { connect as connectHttp2, createServer as createHttp2Server } from 'node:http2';
import { createServer as createHttpsServer, get as httpsGet } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fetch as undiciFetch, request as undiciRequest } from 'undici';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startIngest, type FakeIngest } from '../../test/ingest.js';
import {
  attribute,
  elsewhere,
  eventsSent,
  fetchRaw,
  getRaw,
  listen,
  segmentsSent,
  spansOf,
  tree,
  type Listening,
} from '../../test/spans.js';
import * as Probara from '../index.js';

const TRACE = '0123456789abcdef0123456789abcdef';
const PARENT = 'fedcba9876543210';

let ingest: FakeIngest;
let next: Listening & { seen: { url: string; headers: IncomingHttpHeaders; raw: string[] }[] };
const closing: (() => void)[] = [];

const init = (options: Partial<Probara.NodeOptions> = {}): void => {
  Probara.init({
    dsn: ingest.dsn,
    release: 'api@1.4.0',
    environment: 'test',
    tracesSampleRate: 1,
    onUncaughtException: 'keep-alive',
    ...options,
  });
};

const serve = async (handler: Parameters<typeof createServer>[1]): Promise<Listening> => {
  const server = await listen(createServer(handler));
  closing.push(() => {
    server.close();
  });
  return server;
};

const fetchText = async (url: string, options?: RequestInit): Promise<string> =>
  (await fetch(url, options)).text();

const getText = (url: string): Promise<string> =>
  new Promise((resolve, reject) => {
    get(url, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => {
        resolve(body);
      });
    }).on('error', reject);
  });

beforeEach(async () => {
  ingest = await startIngest();
  const seen: (typeof next)['seen'] = [];
  const server = createServer((request, response) => {
    seen.push({ url: request.url ?? '', headers: request.headers, raw: request.rawHeaders });
    const status = Number(new URL(request.url ?? '/', 'http://x').searchParams.get('status'));
    response.statusCode = status === 0 ? 200 : status;
    response.end('ok');
  });
  next = Object.assign(await listen(elsewhere(server)), { seen });
});

afterEach(async () => {
  await Probara.close(1000);
  await ingest.close();
  next.close();
  for (const close of closing.splice(0)) close();
});

describe('incoming requests', () => {
  it('records each as a segment named by its method until a route is known', async () => {
    init();
    const server = await serve((_request, response) => {
      setTimeout(() => {
        response.end('hi');
      }, 30);
    });
    await getRaw(`${server.origin}/orders/7?page=2&token=abc`, {
      headers: { 'user-agent': 'curl/8', 'x-tenant': 'acme', authorization: 'Bearer s3cret' },
    });
    const [span, ...others] = await segmentsSent(ingest);
    expect(others).toEqual([]);
    expect(span).toMatchObject({ name: 'GET', is_segment: true, status: 'ok' });
    expect(span?.parent_span_id).toBeUndefined();
    const elapsed = (span?.end_timestamp ?? 0) - (span?.start_timestamp ?? 0);
    expect(elapsed).toBeGreaterThanOrEqual(0.028);
    expect(elapsed).toBeLessThan(1);
    const values = Object.fromEntries(
      Object.entries(span?.attributes ?? {}).map(([key, entry]) => [key, entry?.value]),
    );
    expect(values).toMatchObject({
      'sentry.op': 'http.server',
      'sentry.origin': 'auto.http.http_server',
      'sentry.kind': 'server',
      'sentry.segment.name.source': 'url',
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'url.full': `${server.origin}/orders/7?page=2&token=%5BFiltered%5D`,
      'url.path': '/orders/7',
      'url.query': 'page=2&token=%5BFiltered%5D',
      'url.scheme': 'http',
      'server.address': '127.0.0.1',
      'server.port': server.port,
      'network.local.address': '127.0.0.1',
      'network.local.port': server.port,
      'network.transport': 'tcp',
      'network.protocol.name': 'http',
      'network.protocol.version': '1.1',
      'user_agent.original': 'curl/8',
      'http.request.header.x-tenant': ['acme'],
      'sentry.is_localhost': true,
    });
    expect(values['client.port']).toEqual(expect.any(Number));
    expect(JSON.stringify(values)).not.toContain('s3cret');
    for (const personal of ['client.address', 'network.peer.address', 'user.ip_address']) {
      expect(values).not.toHaveProperty(personal);
    }
    expect(values).not.toHaveProperty('http.request.body.data');
  });

  it('continues the trace of the caller', async () => {
    init();
    const server = await serve((_request, response) => response.end());
    await getRaw(server.origin, { headers: { 'sentry-trace': `${TRACE}-${PARENT}-1` } });
    const [span] = await segmentsSent(ingest);
    expect(span).toMatchObject({ trace_id: TRACE, parent_span_id: PARENT, is_segment: true });
    await getRaw(server.origin, { headers: { 'sentry-trace': `${TRACE}-${PARENT}-0` } });
    await getRaw(server.origin, { headers: { traceparent: `00-${TRACE}-${PARENT}-01` } });
    const spans = await segmentsSent(ingest, 2);
    expect(spans.map((sent) => sent.trace_id)).toEqual([TRACE, TRACE]);
  });

  it('collects the address, the headers and the body only when asked for', async () => {
    init({
      dataCollection: {
        userInfo: true,
        cookies: { allow: ['theme'] },
        httpBodies: ['incomingRequest'],
        httpHeaders: { request: { allow: ['tenant'] }, response: { deny: ['internal'] } },
      },
    });
    const server = await serve((request, response) => {
      request.resume();
      request.on('end', () => {
        response.setHeader('x-shard', '4').setHeader('x-internal', 'h1');
        response.setHeader('set-cookie', 'sid=1').end('done');
      });
    });
    await getRaw(`${server.origin}/pay`, {
      method: 'POST',
      body: '{"amount":3,"password":"hunter2"}',
      headers: { 'x-tenant': 'acme', 'x-other': 'no', cookie: 'theme=dark; sid=9' },
    });
    const [span] = await segmentsSent(ingest);
    expect(attribute(span, 'client.address')).toBe('127.0.0.1');
    expect(attribute(span, 'user.ip_address')).toBe('127.0.0.1');
    expect(attribute(span, 'http.request.header.x-tenant')).toEqual(['acme']);
    expect(attribute(span, 'http.request.header.x-other')).toEqual(['[Filtered]']);
    expect(attribute(span, 'http.request.header.cookie')).toEqual(['theme=dark; sid=[Filtered]']);
    expect(attribute(span, 'http.response.header.x-shard')).toEqual(['4']);
    expect(attribute(span, 'http.response.header.x-internal')).toEqual(['[Filtered]']);
    expect(attribute(span, 'http.response.header.set-cookie')).toBeUndefined();
    expect(attribute(span, 'http.request.body.size')).toBe(33);
    expect(attribute(span, 'http.request.body.data')).toBe('{"amount":3,"password":"[Filtered]"}');
  });

  it('leaves out OPTIONS, HEAD, static files and what ignoreIncomingRequests says', async () => {
    init({
      integrations: [
        Probara.httpIntegration({ ignoreIncomingRequests: (path) => path.startsWith('/health') }),
      ],
    });
    const server = await serve((_request, response) => {
      Probara.startSpan({ name: 'inside', onlyIfParent: true }, () => response.end());
    });
    await getRaw(`${server.origin}/a`, { method: 'OPTIONS' });
    await getRaw(`${server.origin}/a`, { method: 'HEAD' });
    await getRaw(`${server.origin}/logo.png?v=2`);
    await getRaw(`${server.origin}/robots.txt`);
    await getRaw(`${server.origin}/healthz`);
    await getRaw(`${server.origin}/last`);
    const spans = await segmentsSent(ingest);
    expect(
      spans.filter((span) => span.is_segment).map((span) => attribute(span, 'url.path')),
    ).toEqual(['/last']);
    expect(spans).toHaveLength(2);
  });

  it('marks failures, and the requests the client left before their answer', async () => {
    init();
    const server = await serve((request, response) => {
      if (request.url === '/fail') {
        response.statusCode = 503;
        response.end();
      }
    });
    await getRaw(`${server.origin}/fail`);
    const [failed] = await segmentsSent(ingest);
    expect(failed).toMatchObject({ status: 'error' });
    expect(attribute(failed, 'sentry.status.message')).toBe('unavailable');
    const socket = connect(server.port, '127.0.0.1');
    socket.write('GET /slow HTTP/1.1\r\nhost: x\r\n\r\n');
    await delay(40);
    socket.destroy();
    const left = (await segmentsSent(ingest, 2)).at(-1);
    expect(left).toMatchObject({ status: 'ok' });
    expect(attribute(left, 'sentry.status.message')).toBe('cancelled');
    expect(attribute(left, 'http.response.status_code')).toBeUndefined();
    expect((left?.end_timestamp ?? 0) - (left?.start_timestamp ?? 0)).toBeGreaterThan(0.02);
  });

  it('lasts as long as a streamed response', async () => {
    init();
    const server = await serve((_request, response) => {
      response.write('a');
      setTimeout(() => response.end('b'), 60);
    });
    await getRaw(server.origin);
    const [span] = await segmentsSent(ingest);
    expect((span?.end_timestamp ?? 0) - (span?.start_timestamp ?? 0)).toBeGreaterThan(0.055);
  });

  it('keeps concurrent requests apart, also while their bodies are read', async () => {
    init();
    const server = await serve((request, response) => {
      const id = new URL(request.url ?? '/', 'http://x').searchParams.get('id') ?? '';
      Probara.setTag('id', id);
      request.on('data', () => undefined);
      request.on('end', () => {
        void delay(10 * (5 - Number(id))).then(() => {
          Probara.startSpan({ name: `work ${id}` }, () => {
            Probara.captureException(new Error(`failed ${id}`));
          });
          response.end();
        });
      });
    });
    await Promise.all(
      [0, 1, 2, 3, 4].map(async (id) => {
        const socket = connect(server.port, '127.0.0.1');
        socket.write(
          `POST /?id=${String(id)} HTTP/1.1\r\nhost: x\r\nconnection: close\r\ncontent-length: 4\r\n\r\nab`,
        );
        await delay(20);
        socket.write('cd');
        socket.resume();
        await new Promise((resolve) => socket.on('close', resolve));
      }),
    );
    const spans = await segmentsSent(ingest, 5);
    const events = await eventsSent(ingest, 5);
    expect(spans).toHaveLength(10);
    for (const event of events) {
      const id = event.tags?.['id'] ?? '';
      expect(event.exception?.values[0]?.value).toBe(`failed ${id}`);
      const work = spans.find((span) => span.name === `work ${id}`);
      const root = spans.find((span) => span.span_id === work?.parent_span_id);
      expect(attribute(root, 'url.query')).toBe(`id=${id}`);
      expect(event.contexts?.['trace']).toMatchObject({
        trace_id: root?.trace_id,
        span_id: work?.span_id,
      });
      expect(event.request?.url).toBe('http://x/');
    }
    expect(new Set(spans.map((span) => span.trace_id)).size).toBe(5);
  });

  it('isolates requests of an app that only reports errors, and sends it no spans', async () => {
    init({ tracesSampleRate: undefined as unknown as number });
    const server = await serve((request, response) => {
      Probara.setTag('path', request.url ?? '');
      Probara.captureException(new Error('boom'));
      response.end();
    });
    await getRaw(`${server.origin}/a`, { headers: { 'sentry-trace': `${TRACE}-${PARENT}` } });
    const [event] = await eventsSent(ingest);
    expect(event?.tags).toEqual({ path: '/a' });
    expect(event?.contexts?.['trace']).toMatchObject({ trace_id: TRACE, parent_span_id: PARENT });
    expect(Probara.getIsolationScope().applyTo({}).tags).toBeUndefined();
    expect(spansOf(ingest)).toEqual([]);
  });

  it('answers as always when its own hooks throw', async () => {
    const fail = (): never => {
      throw new Error('hook');
    };
    init({
      integrations: [
        Probara.httpIntegration({
          ignoreIncomingRequests: fail,
          ignoreOutgoingRequests: fail,
          onSpanCreated: fail,
          onSpanEnd: fail,
        }),
      ],
    });
    const server = await serve((_request, response) => {
      void getText(`${next.origin}/x`).then((body) => response.end(body));
    });
    expect(await fetchRaw(server.origin)).toMatchObject({ status: 200 });
    expect(tree(await segmentsSent(ingest))).toEqual([
      'http.server GET',
      '  http.client GET 127.0.0.1',
    ]);
  });

  it('is turned off by leaving the integration out', async () => {
    init({ integrations: (defaults) => defaults.filter(({ name }) => name !== 'Http') });
    const server = await serve((_request, response) => {
      Probara.startSpan({ name: 'alone' }, () => response.end());
    });
    await getRaw(server.origin);
    expect(tree(await segmentsSent(ingest))).toEqual(['undefined alone']);
  });

  it('records both ends of HTTPS requests', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'probara-node-https-'));
    const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
    const subject = ['-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'];
    const files = ['-keyout', key, '-out', cert];
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', ...files, ...subject],
      {
        stdio: 'ignore',
      },
    );
    const credentials = { key: readFileSync(key), cert: readFileSync(cert) };
    rmSync(dir, { recursive: true });
    init();
    const server = await listen(
      createHttpsServer(credentials, (_request, response) => response.end('safe')),
    );
    closing.push(() => {
      server.close();
    });
    await Probara.startSpan({ name: 'job' }, async () => {
      const options = { port: server.port, path: '/pay', ca: credentials.cert, agent: false };
      await new Promise((resolve) => {
        httpsGet('https://localhost', options, (response) => response.resume().on('end', resolve));
      });
    });
    const spans = await segmentsSent(ingest, 2);
    const url = `https://localhost:${String(server.port)}/pay`;
    const sent = spans.find((span) => attribute(span, 'sentry.op') === 'http.client');
    const served = spans.find((span) => attribute(span, 'sentry.op') === 'http.server');
    expect(attribute(sent, 'url.full')).toBe(url);
    expect(attribute(served, 'url.full')).toBe(url);
    expect(served?.parent_span_id).toBe(sent?.span_id);
    expect(served?.trace_id).toBe(sent?.trace_id);
  });

  it('records the requests of an HTTP/2 server', async () => {
    init();
    const server = await listen(createHttp2Server((_request, response) => response.end('two')));
    const session = connectHttp2(server.origin);
    closing.push(() => {
      session.destroy();
      server.close();
    });
    const stream = session.request({ ':path': '/two?a=1', 'x-tenant': 'acme' });
    stream.resume();
    await new Promise((resolve) => stream.on('close', resolve));
    const [span] = await segmentsSent(ingest);
    expect(span).toMatchObject({ name: 'GET', status: 'ok' });
    expect(attribute(span, 'url.full')).toBe(`${server.origin}/two?a=1`);
    expect(attribute(span, 'network.protocol.version')).toBe('2.0');
    expect(attribute(span, 'http.response.status_code')).toBe(200);
  });
});

describe('outgoing requests', () => {
  const calling = async (call: () => Promise<unknown>): Promise<void> => {
    const server = await serve((_request, response) => {
      void call().then(
        () => response.end(),
        () => response.end('failed'),
      );
    });
    await getRaw(server.origin);
  };

  it.each([
    ['http.get', getText, 'auto.http.client'],
    ['the global fetch', fetchText, 'auto.http.node_fetch'],
    [
      'the fetch of undici',
      async (url: string) => (await undiciFetch(url)).text(),
      'auto.http.node_fetch',
    ],
    [
      'the request of undici',
      async (url: string) => (await undiciRequest(url)).body.text(),
      'auto.http.node_fetch',
    ],
  ])('records %s and hands it the trace once', async (_name, call, origin) => {
    init({ propagateTraceparent: true });
    await calling(() => call(`${next.origin}/items?q=1&secret=x`));
    const spans = await segmentsSent(ingest);
    expect(tree(spans)).toEqual(['http.server GET', '  http.client GET 127.0.0.1']);
    const span = spans.find((sent) => !sent.is_segment);
    const values = Object.fromEntries(
      Object.entries(span?.attributes ?? {}).map(([key, entry]) => [key, entry?.value]),
    );
    expect(values).toMatchObject({
      'sentry.origin': origin,
      'sentry.kind': 'client',
      'http.request.method': 'GET',
      'url.full': `${next.origin}/items?q=1&secret=%5BFiltered%5D`,
      'server.address': '127.0.0.1',
      'server.port': next.port,
      'network.peer.address': '127.0.0.1',
      'network.peer.port': next.port,
      'http.response.status_code': 200,
    });
    const [seen] = next.seen;
    expect(seen?.headers['sentry-trace']).toBe(
      `${String(span?.trace_id)}-${String(span?.span_id)}-1`,
    );
    expect(seen?.headers['traceparent']).toBe(
      `00-${String(span?.trace_id)}-${String(span?.span_id)}-01`,
    );
    expect(seen?.headers['baggage']).toContain(`sentry-trace_id=${String(span?.trace_id)}`);
    const names = (seen?.raw ?? []).filter((_value, index) => index % 2 === 0);
    for (const name of ['sentry-trace', 'baggage', 'traceparent']) {
      expect(names.filter((given) => given.toLowerCase() === name)).toHaveLength(1);
    }
  });

  it.each([
    [
      'http.request',
      (url: string, headers: Record<string, string>) =>
        new Promise((resolve) => {
          httpRequest(url, { headers }, (response) => {
            response.resume().on('end', resolve);
          }).end();
        }),
    ],
    ['fetch', (url: string, headers: Record<string, string>) => fetchText(url, { headers })],
  ])('keeps the trace headers %s was given, and joins its baggage', async (_name, call) => {
    init();
    await calling(async () => {
      await call(`${next.origin}/a`, { baggage: 'tenant=acme' });
      await call(`${next.origin}/b`, { 'sentry-trace': `${TRACE}-${PARENT}-1` });
    });
    await segmentsSent(ingest);
    expect(next.seen[0]?.headers['baggage']).toMatch(/^tenant=acme,\s?sentry-/);
    expect(next.seen[0]?.raw.filter((name) => name.toLowerCase() === 'baggage')).toHaveLength(1);
    expect(next.seen[1]?.headers['sentry-trace']).toBe(`${TRACE}-${PARENT}-1`);
    expect(next.seen[1]?.headers['baggage']).toBeUndefined();
  });

  it('marks failed answers and refused connections', async () => {
    init();
    const closed = await listen(createServer());
    closed.close();
    await calling(async () => {
      await getText(`${next.origin}/?status=404`);
      await fetchText(`${next.origin}/?status=500`);
      await getText(closed.origin).catch(() => undefined);
      await fetchText(closed.origin).catch(() => undefined);
    });
    const spans = (await segmentsSent(ingest)).filter((span) => !span.is_segment);
    expect(spans.map((span) => span.status)).toEqual(['error', 'error', 'error', 'error']);
    expect(spans.map((span) => attribute(span, 'http.response.status_code'))).toEqual([
      404,
      500,
      undefined,
      undefined,
    ]);
    expect(attribute(spans[0], 'sentry.status.message')).toBe('not_found');
  });

  it('never records nor marks the requests of the SDK itself', async () => {
    init();
    await calling(async () => {
      Probara.captureException(new Error('one'));
      await Probara.flush();
    });
    expect(tree(await segmentsSent(ingest))).toEqual(['http.server GET']);
    for (const { headers } of ingest.received) expect(headers['sentry-trace']).toBeUndefined();
    expect(ingest.events()[0]?.breadcrumbs).toBeUndefined();
  });

  it('leaves a breadcrumb for each request of node:http', async () => {
    init();
    await calling(async () => {
      await getText(`${next.origin}/?status=404&token=a`);
      Probara.captureException(new Error('after'));
    });
    const [event] = await eventsSent(ingest);
    expect(event?.breadcrumbs?.values).toMatchObject([
      {
        type: 'http',
        category: 'http',
        level: 'warning',
        data: {
          method: 'GET',
          url: `${next.origin}/?status=404&token=%5BFiltered%5D`,
          status_code: 404,
        },
      },
    ]);
  });

  it('sends the failed requests of node:http to the targets of httpErrors, as those of fetch', async () => {
    const failing = await serve((request, response) => {
      response.statusCode = Number(
        new URL(request.url ?? '', 'http://x').searchParams.get('status'),
      );
      response.end('failed');
    });
    init({ httpErrors: { targets: [failing.origin], statuses: [[400, 599]] } });
    for (const status of [200, 401, 404, 503]) {
      expect(await getText(`${failing.origin}/orders?status=${String(status)}&token=s3cret`)).toBe(
        'failed',
      );
    }
    await getText(`${next.origin}/other`);
    const events = await eventsSent(ingest);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      transaction: 'GET /orders',
      contexts: { response: { status_code: 503 } },
      exception: {
        values: [
          { value: 'GET /orders → 503', mechanism: { type: 'http.client', handled: false } },
        ],
      },
    });
    expect(JSON.stringify(events)).not.toContain('s3cret');
  });

  it('does not touch what tracePropagationTargets and ignoreOutgoingRequests leave out', async () => {
    init({
      tracePropagationTargets: ['/in'],
      integrations: [
        Probara.httpIntegration({ ignoreOutgoingRequests: (url) => url.endsWith('/skip') }),
        Probara.nodeFetchIntegration({ ignoreOutgoingRequests: (url) => url.endsWith('/skip') }),
      ],
    });
    await calling(async () => {
      for (const call of [getText, fetchText]) {
        for (const path of ['/in', '/out', '/skip']) await call(`${next.origin}${path}`);
      }
    });
    const spans = await segmentsSent(ingest);
    expect(spans.filter((span) => !span.is_segment)).toHaveLength(4);
    expect(next.seen.map(({ headers }) => headers['sentry-trace'] !== undefined)).toEqual([
      true,
      false,
      false,
      true,
      false,
      false,
    ]);
  });

  it('still throws the errors of requests nobody listens to, and still drops unread answers', async () => {
    init();
    const request = httpRequest(`${next.origin}/unread`);
    const socketFree = new Promise((resolve) => request.on('close', resolve));
    request.end();
    await socketFree;
    expect(request.listenerCount('error')).toBe(0);
    expect(request.listenerCount('response')).toBe(0);
  });
});
