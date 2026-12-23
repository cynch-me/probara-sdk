/** The spans and errors of Express 4 and 5 applications, over real sockets. */
import express, { type NextFunction, type Request, type Response } from 'express';
import express4 from 'express4';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startIngest, type FakeIngest } from '../../test/ingest.js';
import {
  attribute,
  eventsSent,
  fetchRaw,
  getRaw,
  listen,
  segmentsSent,
  tree,
  type Listening,
} from '../../test/spans.js';
import * as Probara from '../index.js';

let ingest: FakeIngest;
let server: Listening | undefined;

beforeEach(async () => {
  ingest = await startIngest();
});

afterEach(async () => {
  server?.close();
  server = undefined;
  await Probara.close(1000);
  await ingest.close();
});

const init = (options: Partial<Probara.NodeOptions> = {}): void => {
  Probara.init({
    dsn: ingest.dsn,
    release: 'api@1.4.0',
    tracesSampleRate: 1,
    onUncaughtException: 'keep-alive',
    ...options,
  });
};

const serve = async (app: Parameters<typeof createServer>[1]): Promise<string> => {
  server = await listen(createServer(app));
  return server.origin;
};

/** Runs `run` no sooner than `ms` from now: a timer alone counts from when its loop turn began. */
function after(ms: number, run: () => void): void {
  const due = performance.now() + ms;
  const check = (): void => {
    if (performance.now() >= due) run();
    else setTimeout(check, 1);
  };
  setTimeout(check, ms);
}

describe.each([
  ['Express 5', express],
  ['Express 4', express4],
])('%s', (_name, framework) => {
  /** What only Express 4 adds to every application by itself. */
  const own = framework === express ? [] : ['  middleware query', '  middleware expressInit'];

  const application = () => {
    const app = framework();
    const orders = framework.Router({ mergeParams: true });
    app.use(function authenticate(_request, _response, next) {
      after(15, next);
    });
    app.use('/shops/:shop/orders', orders);
    orders.get(
      '/:id',
      (_request, _response, next) => {
        next();
      },
      (request: Request, response: Response) => {
        Probara.startSpan({ name: 'load order', op: 'db' }, () => undefined);
        Probara.setTag('id', String(request.params['id']));
        after(20, () => response.send('order'));
      },
    );
    orders.post('/:id/fail', () => {
      throw new Error('declined');
    });
    orders.get('/:id/missing', (_request, _response, next: NextFunction) => {
      next(Object.assign(new Error('no such order'), { status: 404 }));
    });
    return app;
  };

  it('names the request by its route and records each layer it ran through', async () => {
    init();
    const origin = await serve(application());
    expect(await getRaw(`${origin}/shops/9/orders/7?x=1`)).toContain('order');
    const spans = await segmentsSent(ingest);
    expect(tree(spans)).toEqual([
      'http.server GET /shops/:shop/orders/:id',
      ...own,
      '  middleware authenticate',
      '  router /shops/:shop/orders',
      '    handler /shops/:shop/orders/:id',
      '      db load order',
    ]);
    const [root] = spans.filter((span) => span.is_segment);
    expect(attribute(root, 'http.route')).toBe('/shops/:shop/orders/:id');
    expect(attribute(root, 'sentry.segment.name.source')).toBe('route');
    const lasted = (span: (typeof spans)[number] | undefined) =>
      (span?.end_timestamp ?? 0) - (span?.start_timestamp ?? 0);
    const by = (name: string) => spans.find((span) => span.name === name && !span.is_segment);
    const layer = by('authenticate');
    expect(attribute(layer, 'sentry.origin')).toBe('auto.http.express');
    expect(attribute(layer, 'express.type')).toBe('middleware');
    expect(attribute(layer, 'express.name')).toBe('authenticate');
    expect(lasted(layer)).toBeGreaterThan(0.0149);
    const router = by('/shops/:shop/orders');
    expect(layer?.end_timestamp).toBeLessThanOrEqual(router?.start_timestamp ?? 0);
    const handler = by('/shops/:shop/orders/:id');
    expect(attribute(handler, 'express.type')).toBe('request_handler');
    expect(attribute(handler, 'http.route')).toBe('/shops/:shop/orders/:id');
    expect(lasted(handler)).toBeGreaterThan(0.0199);
  });

  it('sends the errors of routes once, linked to their span, but not those below 500', async () => {
    init();
    const origin = await serve(application());
    expect((await fetchRaw(`${origin}/shops/9/orders/7/missing`)).status).toBe(404);
    expect((await fetchRaw(`${origin}/shops/9/orders/7/fail`, { method: 'POST' })).status).toBe(
      500,
    );
    const spans = await segmentsSent(ingest, 2);
    const events = await eventsSent(ingest);
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toMatchObject({
      transaction: 'POST /shops/:shop/orders/:id/fail',
      exception: {
        values: [
          { value: 'declined', mechanism: { type: 'auto.middleware.express', handled: false } },
        ],
      },
    });
    const failed = spans.find(
      (span) => span.name === '/shops/:shop/orders/:id/fail' && !span.is_segment,
    );
    expect(failed?.status).toBe('error');
    expect(event?.contexts?.['trace']).toMatchObject({
      trace_id: failed?.trace_id,
      span_id: failed?.span_id,
    });
  });

  it('leaves the errors to probaraErrorHandler when the app uses it', async () => {
    init();
    const app = framework();
    app.use(Probara.probaraRequestHandler());
    app.get('/teapot', () => {
      throw Object.assign(new Error('teapot'), { status: 418 });
    });
    app.get('/broken', () => {
      throw new Error('broken');
    });
    app.use(
      Probara.probaraErrorHandler({
        shouldHandleError: (error) => (error as { status?: number }).status === 418,
      }),
    );
    const origin = await serve(app);
    await getRaw(`${origin}/broken`);
    await getRaw(`${origin}/teapot`);
    const spans = await segmentsSent(ingest, 2);
    expect(spans.filter((span) => span.is_segment)).toHaveLength(2);
    const events = await eventsSent(ingest);
    expect(events.map((event) => event.exception?.values[0]?.value)).toEqual(['teapot']);
    expect(events[0]?.exception?.values[0]?.mechanism?.type).toBe('express');
  });

  it('leaves out the layers its options name, and keeps the names of what is inside', async () => {
    init({
      integrations: [
        Probara.expressIntegration({
          ignoreLayers: ['authenticate', /^query$|^expressInit$/],
          ignoreLayersType: ['router'],
          shouldHandleError: false,
        }),
      ],
    });
    const origin = await serve(application());
    await getRaw(`${origin}/shops/9/orders/7`);
    await getRaw(`${origin}/shops/9/orders/7/fail`, { method: 'POST' });
    const spans = await segmentsSent(ingest, 2);
    expect(tree(spans)).toEqual([
      'http.server GET /shops/:shop/orders/:id',
      '  handler /shops/:shop/orders/:id',
      '    db load order',
      'http.server POST /shops/:shop/orders/:id/fail',
      '  handler /shops/:shop/orders/:id/fail',
    ]);
    expect(ingest.events()).toEqual([]);
  });

  it('keeps concurrent requests and their tags apart', async () => {
    init();
    const origin = await serve(application());
    await Promise.all([1, 2, 3].map((id) => getRaw(`${origin}/shops/1/orders/${String(id)}`)));
    const spans = await segmentsSent(ingest, 3);
    expect(new Set(spans.map((span) => span.trace_id)).size).toBe(3);
    for (const trace of new Set(spans.map((span) => span.trace_id))) {
      expect(tree(spans.filter((span) => span.trace_id === trace))).toHaveLength(5 + own.length);
    }
  });

  it('works as if it was not there once closed', async () => {
    init();
    const origin = await serve(application());
    await Probara.close();
    expect(await getRaw(`${origin}/shops/9/orders/7`)).toContain('order');
    expect(ingest.received).toEqual([]);
  });
});
