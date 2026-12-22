/** The spans and errors of tRPC procedures, over real sockets. */
import { TRPCError, initTRPC } from '@trpc/server';
import { createHTTPHandler } from '@trpc/server/adapters/standalone';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, eventsSent, fetchRaw, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

function application(options?: Probara.TrpcMiddlewareOptions): Promise<string> {
  const t = initTRPC.create();
  const procedure = t.procedure.use(Probara.trpcMiddleware(options));
  const router = t.router({
    find: procedure.query(() => {
      Probara.setTag('procedure', 'find');
      Probara.startSpan({ name: 'load planet', op: 'db' }, () => undefined);
      return 'mars';
    }),
    fail: procedure
      .input((given) => given as { planet: string })
      .mutation(() => {
        throw new Error('declined');
      }),
    missing: procedure.query(() => {
      throw new TRPCError({ code: 'NOT_FOUND' });
    }),
  });
  return sdk.serve(createHTTPHandler({ router }));
}

const post = (origin: string) =>
  fetchRaw(`${origin}/fail`, {
    method: 'POST',
    body: '{"planet":"pluto"}',
    headers: { 'content-type': 'application/json' },
  });

describe('tRPC', () => {
  it('records each procedure inside its request', async () => {
    sdk.init();
    const { body } = await fetchRaw(`${await application()}/find`);
    expect(body).toContain('mars');
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual(['http.server GET', '  rpc trpc/find', '    db load planet']);
    const procedure = spans.find(({ name }) => name === 'trpc/find');
    expect(attribute(procedure, 'sentry.origin')).toBe('auto.rpc.trpc');
    expect(attribute(procedure, 'rpc.system.name')).toBe('trpc');
    expect(attribute(procedure, 'rpc.method')).toBe('find');
    expect(attribute(procedure, 'trpc.procedure_type')).toBe('query');
  });

  it('sends the error of a procedure once, in a scope of its own, without its input', async () => {
    sdk.init();
    const origin = await application();
    expect((await fetchRaw(`${origin}/find,missing?batch=1`)).body).toContain('NOT_FOUND');
    expect((await post(origin)).status).toBe(500);
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(spans.find(({ name }) => name === 'trpc/fail')?.status).toBe('error');
    const events = await eventsSent(sdk.ingest, 2);
    expect(events).toHaveLength(2);
    const [missing, failed] = events;
    expect(missing?.tags?.['procedure']).toBeUndefined();
    expect(failed?.exception?.values.at(-1)).toMatchObject({
      mechanism: { type: 'auto.rpc.trpc.middleware', handled: false },
    });
    expect(failed?.request?.url).toContain('/fail');
    expect(failed?.contexts?.['trpc']).toEqual({
      procedure_path: 'fail',
      procedure_type: 'mutation',
    });
  });

  it('sends the input when asked, filters errors and can be its own segment', async () => {
    sdk.init();
    const origin = await application({
      attachRpcInput: true,
      forceTransaction: true,
      shouldHandleError: (error) => (error as TRPCError).code !== 'NOT_FOUND',
    });
    await fetchRaw(`${origin}/missing`);
    await post(origin);
    const spans = await segmentsSent(sdk.ingest, 4);
    expect(spans.filter(({ is_segment }) => is_segment).map(({ name }) => name)).toContain(
      'trpc/fail',
    );
    const events = await eventsSent(sdk.ingest);
    expect(events).toHaveLength(1);
    expect(events[0]?.contexts?.['trpc']).toMatchObject({ input: { planet: 'pluto' } });
  });
});
