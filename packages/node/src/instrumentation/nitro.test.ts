/** The spans and errors of what Nitro is made of: h3, srvx and unstorage. */
import { H3, HTTPError } from 'h3';
import { toNodeHandler } from 'h3/node';
import { tracingPlugin } from 'h3/tracing';
import { serve } from 'srvx/node';
import { tracingPlugin as serverTracing } from 'srvx/tracing';
import { createStorage } from 'unstorage';
import { withTracing } from 'unstorage/tracing';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, eventsSent, getRaw, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

function application(): Promise<string> {
  const storage = withTracing(createStorage<{ total: number }>());
  const app = new H3({ plugins: [tracingPlugin()] });
  app.use((_event, next) => next());
  app.get('/orders/:id', async () => {
    await storage.setItem('orders:1', { total: 3 });
    await storage.getItem('orders:1');
    await storage.getItem('orders:2');
    return 'found';
  });
  app.get('/fail', () => {
    throw new Error('declined');
  });
  app.get('/missing', () => {
    throw new HTTPError({ status: 404 });
  });
  app.get('/broken', () => {
    throw new HTTPError({ status: 503, message: 'no stock' });
  });
  return sdk.serve(toNodeHandler(app));
}

describe('Nitro', () => {
  it('names the request by its route and records its steps and its storage', async () => {
    sdk.init();
    expect(await getRaw(`${await application()}/orders/7`)).toBe('found');
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'http.server GET /orders/:id',
      '  middleware middleware',
      '    http.server.handler GET /orders/:id',
      '      cache.put setItem',
      '      cache.get getItem',
      '      cache.get getItem',
    ]);
    const [root] = spans.filter(({ is_segment }) => is_segment);
    expect(attribute(root, 'http.route')).toBe('/orders/:id');
    expect(attribute(root, 'url.path.parameter.id')).toBe('7');
    const [put, hit, miss] = spans.filter(({ name }) => name.endsWith('Item'));
    expect(attribute(put, 'sentry.origin')).toBe('auto.cache.nitro');
    expect(attribute(put, 'db.system.name')).toBe('memory');
    expect(attribute(put, 'cache.key')).toBeUndefined();
    expect(attribute(hit, 'cache.hit')).toBe(true);
    expect(attribute(miss, 'cache.hit')).toBe(false);
  });

  it('sends the errors of the server once, without tracing too', async () => {
    sdk.init({ tracesSampleRate: undefined } as never);
    const origin = await application();
    for (const path of ['fail', 'missing', 'broken']) await getRaw(`${origin}/${path}`);
    const events = await eventsSent(sdk.ingest, 2);
    expect(events.map(({ exception }) => exception?.values.at(-1)?.value)).toEqual([
      'declined',
      'no stock',
    ]);
    expect(events[0]?.exception?.values.at(-1)?.mechanism).toMatchObject({
      type: 'auto.http.nitro',
      handled: false,
    });
    expect(events[0]?.transaction).toBe('GET /fail');
  });

  it('leaves out what its options say, and sends keys when asked', async () => {
    sdk.init({
      dataCollection: { databaseQueryData: true },
      integrations: [Probara.nitroIntegration({ middleware: false, shouldHandleError: false })],
    });
    const origin = await application();
    await getRaw(`${origin}/fail`);
    await getRaw(`${origin}/orders/7`);
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(spans.filter((span) => attribute(span, 'sentry.op') === 'middleware')).toEqual([]);
    const put = spans.find(({ name }) => name === 'setItem');
    expect(attribute(put, 'cache.key')).toEqual(['orders:1']);
    expect(sdk.ingest.events()).toEqual([]);
  });

  it('records no storage with `storage: false`', async () => {
    sdk.init({ integrations: [Probara.nitroIntegration({ storage: false })] });
    await getRaw(`${await application()}/orders/7`);
    const spans = await segmentsSent(sdk.ingest);
    expect(spans.filter(({ name }) => name.endsWith('Item'))).toEqual([]);
  });

  it('records the middleware of srvx by its name', async () => {
    sdk.init();
    const server = serve({
      port: 0,
      hostname: '127.0.0.1',
      silent: true,
      middleware: [
        function gate(_request, next) {
          return next();
        },
      ],
      plugins: [serverTracing()],
      fetch: () => new Response('served'),
    });
    await server.ready();
    sdk.after(() => server.close(true));
    expect(await getRaw(String(server.url))).toContain('served');
    expect(tree(await segmentsSent(sdk.ingest))).toEqual(['http.server GET', '  middleware gate']);
  });
});
