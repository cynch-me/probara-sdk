/** The spans and errors of Hono applications served by Node, over real sockets. */
import '../register.js';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, eventsSent, fetchRaw, getRaw, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

describe('Hono', () => {
  const application = () => {
    const books = new Hono();
    books.get('/:id', (context) => {
      Probara.startSpan({ name: 'load book', op: 'db' }, () => undefined);
      return context.text('book');
    });
    books.get('/:id/fail', () => {
      throw new Error('declined');
    });
    books.get('/:id/missing', () => {
      throw new HTTPException(404);
    });
    const app = new Hono();
    app.use(async function authenticate(_context, next) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      await next();
    });
    app.use('/books/*', async (_context, next) => {
      await next();
    });
    app.route('/books', books);
    app.onError((error, context) =>
      context.text('oops', error instanceof HTTPException ? error.status : 500),
    );
    return app;
  };
  const listener = (app: Hono) => {
    const listen = getRequestListener(app.fetch);
    return (...[request, response]: Parameters<Parameters<typeof sdk.serve>[0]>) => {
      void listen(request, response);
    };
  };

  it('names the request by its route and records its middleware and handler', async () => {
    sdk.init();
    const origin = await sdk.serve(listener(application()));
    expect(await getRaw(`${origin}/books/7?x=1`)).toContain('book');
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'http.server GET /books/:id',
      '  middleware authenticate',
      '  middleware <anonymous>',
      '  handler /books/:id',
      '    db load book',
    ]);
    const handler = spans.find((span) => span.name === '/books/:id');
    expect(attribute(handler, 'sentry.origin')).toBe('auto.http.hono');
    expect(attribute(handler, 'http.route')).toBe('/books/:id');
    const middleware = spans.find((span) => span.name === 'authenticate');
    expect(attribute(middleware, 'sentry.origin')).toBe('auto.middleware.hono');
    expect(attribute(middleware, 'hono.type')).toBe('middleware');
  });

  it('sends the errors of handlers once, linked to their span, but not those below 500', async () => {
    sdk.init();
    const origin = await sdk.serve(listener(application()));
    expect((await fetchRaw(`${origin}/books/7/missing`)).status).toBe(404);
    expect((await fetchRaw(`${origin}/books/7/fail`)).status).toBe(500);
    const spans = await segmentsSent(sdk.ingest, 2);
    const events = await eventsSent(sdk.ingest);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      transaction: 'GET /books/:id/fail',
      exception: {
        values: [
          {
            value: 'declined',
            mechanism: { type: 'auto.http.hono.context_error', handled: false },
          },
        ],
      },
    });
    const failed = spans.find((span) => span.name === '/books/:id/fail');
    expect(failed?.status).toBe('error');
    expect(events[0]?.contexts?.['trace']).toMatchObject({ span_id: failed?.span_id });
  });

  it('shares the request with probaraHono, which then sends its errors', async () => {
    sdk.init();
    const app = new Hono();
    app.use(Probara.probaraHono({ shouldHandleError: () => false }));
    app.get('/fail', () => {
      throw new Error('declined');
    });
    app.get('/ok', (context) => {
      Probara.captureMessage('here');
      return context.text('ok');
    });
    const origin = await sdk.serve(listener(app));
    await getRaw(`${origin}/fail`);
    await getRaw(`${origin}/ok`);
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(tree(spans)).toEqual([
      'http.server GET /fail',
      '  handler /fail',
      'http.server GET /ok',
      '  handler /ok',
    ]);
    const events = await eventsSent(sdk.ingest);
    expect(events.map((event) => event.message)).toEqual(['here']);
    expect(events[0]?.contexts?.['trace']).toMatchObject({
      span_id: spans.find((span) => span.name === '/ok')?.span_id,
    });
  });

  it('answers requests made without a server', async () => {
    sdk.init();
    expect(await (await application().request('/books/7')).text()).toBe('book');
  });
});
