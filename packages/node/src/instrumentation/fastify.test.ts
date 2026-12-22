/** The spans and errors of Fastify 4 and 5 applications, over real sockets. */
import Fastify, { type FastifyInstance } from 'fastify';
import Fastify4 from 'fastify4';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, eventsSent, fetchRaw, getRaw, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

describe.each([
  ['Fastify 5', Fastify],
  ['Fastify 4', Fastify4 as unknown as typeof Fastify],
])('%s', (_name, framework) => {
  const application = async (prepare?: (app: FastifyInstance) => Promise<void>) => {
    const app = framework();
    await prepare?.(app);
    app.addHook('onRequest', async function checkToken() {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    app.addHook('preHandler', (_request, _reply, done) => {
      done();
    });
    await app.register(
      (instance, _options, done) => {
        instance.get('/:id', async () => {
          await Probara.startSpan({ name: 'load cart', op: 'db' }, () => Promise.resolve());
          return 'cart';
        });
        instance.post('/:id/pay', () => {
          throw new Error('declined');
        });
        instance.get('/:id/missing', () => {
          throw Object.assign(new Error('no such cart'), { statusCode: 404 });
        });
        done();
      },
      { prefix: '/carts' },
    );
    await app.listen({ port: 0, host: '127.0.0.1' });
    sdk.after(() => app.close());
    return `http://127.0.0.1:${String((app.server.address() as { port: number }).port)}`;
  };

  it('names the request by its route and records its hooks and handler', async () => {
    sdk.init();
    const origin = await application();
    expect(await getRaw(`${origin}/carts/7?x=1`)).toBe('cart');
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'http.server GET /carts/:id',
      '  middleware fastify - onRequest',
      '  middleware fastify - preHandler',
      '  handler /carts/:id',
      '    db load cart',
    ]);
    const hook = spans.find((span) => span.name === 'fastify - onRequest');
    expect(attribute(hook, 'sentry.origin')).toBe('auto.http.fastify');
    expect(attribute(hook, 'fastify.type')).toBe('hook');
    expect(attribute(hook, 'hook.name')).toBe('fastify - onRequest');
    expect(attribute(hook, 'hook.callback.name')).toBe('checkToken');
    const handler = spans.find((span) => span.name === '/carts/:id');
    expect(attribute(handler, 'fastify.type')).toBe('request-handler');
    expect(attribute(handler, 'http.route')).toBe('/carts/:id');
  });

  it('sends the errors of handlers once, linked to their span, but not those below 500', async () => {
    sdk.init({ dataCollection: { httpBodies: ['incomingRequest'] } });
    const origin = await application();
    expect((await fetchRaw(`${origin}/carts/7/missing`)).status).toBe(404);
    const paid = await fetchRaw(`${origin}/carts/7/pay`, {
      method: 'POST',
      body: '{"amount":3}',
      headers: { 'content-type': 'application/json' },
    });
    expect(paid.status).toBe(500);
    const spans = await segmentsSent(sdk.ingest, 2);
    const events = await eventsSent(sdk.ingest);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      transaction: 'POST /carts/:id/pay',
      request: { data: { amount: 3 } },
      exception: {
        values: [
          { value: 'declined', mechanism: { type: 'auto.function.fastify', handled: false } },
        ],
      },
    });
    const failed = spans.find((span) => span.name === '/carts/:id/pay');
    expect(failed?.status).toBe('error');
    expect(events[0]?.contexts?.['trace']).toMatchObject({ trace_id: failed?.trace_id });
  });

  it('shares the request with probaraFastify, which then sends its errors', async () => {
    sdk.init({
      integrations: [Probara.fastifyIntegration({ instrumentHooks: ['preHandler'] })],
    });
    const origin = await application(async (app: FastifyInstance) => {
      await app.register(Probara.probaraFastify, { shouldHandleError: () => true });
    });
    await getRaw(`${origin}/carts/7/missing`);
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'http.server GET /carts/:id/missing',
      '  middleware fastify -> probara - preHandler',
      '  handler /carts/:id/missing',
    ]);
    const events = await eventsSent(sdk.ingest);
    expect(events.map((event) => event.exception?.values[0]?.mechanism?.type)).toEqual(['fastify']);
  });
});
