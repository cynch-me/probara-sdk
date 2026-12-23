/** The spans and errors of Koa 2 and 3 applications, over real sockets. */
import type { RequestListener } from 'node:http';
import Router from '@koa/router';
import Koa, { type Context } from 'koa';
import Koa2 from 'koa2';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, eventsSent, fetchRaw, getRaw, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

describe.each([
  ['Koa 3', Koa],
  ['Koa 2', Koa2],
])('%s', (_name, Framework) => {
  const listener = (app: Koa): RequestListener => {
    const answer = app.callback();
    return (request, response) => {
      void answer(request, response);
    };
  };
  const application = () => {
    const app = new Framework();
    app.silent = true;
    const router = new Router({ prefix: '/items' });
    router.get('/:id', async (context: Context) => {
      await Probara.startSpan({ name: 'load item', op: 'db' }, () => Promise.resolve());
      context.body = 'item';
    });
    router.get('/:id/fail', () => {
      throw new Error('declined');
    });
    router.get('/:id/missing', (context: Context) => {
      context.throw(404, 'no such item');
    });
    app.use(async function timing(_context, next) {
      await next();
    });
    app.use(router.routes());
    return app;
  };

  it('names the request by its route and records each middleware', async () => {
    sdk.init();
    const origin = await sdk.serve(listener(application()));
    expect(await getRaw(`${origin}/items/7?x=1`)).toBe('item');
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'http.server GET /items/:id',
      '  middleware timing',
      '    router /items/:id',
      '      db load item',
    ]);
    const route = spans.find((span) => span.name === '/items/:id');
    expect(attribute(route, 'sentry.origin')).toBe('auto.http.koa');
    expect(attribute(route, 'koa.type')).toBe('router');
    expect(attribute(route, 'http.route')).toBe('/items/:id');
    const timing = spans.find((span) => span.name === 'timing');
    expect(attribute(timing, 'koa.type')).toBe('middleware');
    expect(attribute(timing, 'code.function.name')).toBe('timing');
  });

  it('sends the errors no middleware caught once, linked to their span', async () => {
    sdk.init();
    const origin = await sdk.serve(listener(application()));
    expect((await fetchRaw(`${origin}/items/7/missing`)).status).toBe(404);
    expect((await fetchRaw(`${origin}/items/7/fail`)).status).toBe(500);
    const spans = await segmentsSent(sdk.ingest, 2);
    const events = await eventsSent(sdk.ingest);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      transaction: 'GET /items/:id/fail',
      exception: {
        values: [{ value: 'declined', mechanism: { type: 'auto.middleware.koa', handled: false } }],
      },
    });
    const failed = spans.find((span) => span.name === '/items/:id/fail');
    expect(failed?.status).toBe('error');
    expect(events[0]?.contexts?.['trace']).toMatchObject({ span_id: failed?.span_id });
  });

  it('answers as always when the options of the app throw', async () => {
    const fail = () => {
      throw new Error('broken option');
    };
    sdk.init({
      integrations: [Probara.koaIntegration({ shouldHandleError: fail })],
      beforeSendSpan: fail,
      beforeSend: fail,
    });
    const origin = await sdk.serve(listener(application()));
    expect(await getRaw(`${origin}/items/7`)).toBe('item');
    expect((await fetchRaw(`${origin}/items/7/fail`)).status).toBe(500);
  });

  it('sends nothing for an error a middleware answers, and leaves out the types it is told', async () => {
    sdk.init({ integrations: [Probara.koaIntegration({ ignoreLayersType: ['middleware'] })] });
    const app = new Framework();
    app.use(async function answer(context, next) {
      try {
        await next();
      } catch {
        context.body = 'handled';
      }
    });
    app.use(application().middleware[1] as Koa.Middleware);
    const origin = await sdk.serve(listener(app));
    expect(await getRaw(`${origin}/items/7/fail`)).toBe('handled');
    expect(tree(await segmentsSent(sdk.ingest))).toEqual([
      'http.server GET /items/:id/fail',
      '  router /items/:id/fail',
    ]);
    expect(sdk.ingest.events()).toEqual([]);
  });
});
