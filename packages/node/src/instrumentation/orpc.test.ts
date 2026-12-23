/** The spans and errors of oRPC procedures, over real sockets. */
import '../register.js';
import { ORPCError, os } from '@orpc/server';
import { RPCHandler } from '@orpc/server/node';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, eventsSent, fetchRaw, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

describe('oRPC', () => {
  const application = (): Promise<string> => {
    const handler = new RPCHandler({
      planets: {
        find: os.handler(() => {
          Probara.startSpan({ name: 'load planet', op: 'db' }, () => undefined);
          return 'mars';
        }),
        fail: os.handler(() => {
          throw new Error('declined');
        }),
        missing: os.handler(() => {
          throw new ORPCError('NOT_FOUND');
        }),
      },
    });
    return sdk.serve((request, response) => {
      void handler.handle(request, response, { prefix: '/rpc' });
    });
  };
  const call = (origin: string, name: string) =>
    fetchRaw(`${origin}/rpc/planets/${name}`, {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    });

  it('names the request by its procedure and records it', async () => {
    sdk.init();
    const origin = await application();
    expect((await call(origin, 'find')).body).toContain('mars');
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'http.server POST planets/find',
      '  rpc planets/find',
      '    db load planet',
    ]);
    const procedure = spans.find((span) => span.name === 'planets/find');
    expect(attribute(procedure, 'sentry.origin')).toBe('auto.rpc.orpc');
    expect(attribute(procedure, 'rpc.system.name')).toBe('orpc');
    expect(attribute(procedure, 'rpc.method')).toBe('planets/find');
  });

  it('sends the errors of procedures once, but not those the client caused', async () => {
    sdk.init();
    const origin = await application();
    expect((await call(origin, 'missing')).status).toBe(404);
    expect((await call(origin, 'fail')).status).toBe(500);
    const spans = await segmentsSent(sdk.ingest, 2);
    const events = await eventsSent(sdk.ingest);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      transaction: 'POST planets/fail',
      contexts: { orpc: { procedure_path: 'planets/fail' } },
      exception: {
        values: [{ value: 'declined', mechanism: { type: 'auto.rpc.orpc', handled: false } }],
      },
    });
    const failed = spans.find((span) => span.name === 'planets/fail');
    expect(failed?.status).toBe('error');
    expect(events[0]?.contexts?.['trace']).toMatchObject({ span_id: failed?.span_id });
  });
});
