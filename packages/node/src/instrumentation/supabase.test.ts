/** The spans and errors of supabase-js, against a stub of its API. */
import { createServer } from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, elsewhere, eventsSent, listen, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

async function connect() {
  const server = elsewhere(
    createServer((request, response) => {
      const url = request.url ?? '';
      const answer = (status: number, body: unknown): void => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      request.resume();
      if (url.startsWith('/auth')) answer(400, { error_code: 'bad_jwt', msg: 'wrong password' });
      else if (url.startsWith('/rest/v1/taken')) {
        answer(409, {
          code: '23505',
          message: 'duplicate key value',
          details: 'Key (email)=(ana@shop.test) already exists.',
        });
      } else answer(200, [{ id: 1 }, { id: 2 }]);
    }),
  );
  const listening = await listen(server);
  sdk.after(() => {
    listening.close();
  });
  const { origin } = listening;
  return { origin, supabase: createClient(origin, 'anon-key') };
}

const inRequest = (run: () => Promise<unknown>) =>
  Probara.startSpan({ name: 'request', op: 'http.server' }, run);

describe('Supabase', () => {
  it('records each query without its filters and values', async () => {
    const { supabase, origin } = await connect();
    sdk.init({ integrations: [Probara.supabaseIntegration({ supabaseClient: supabase })] });
    await inRequest(async () => {
      const { data } = await supabase.from('orders').select('id').eq('email', 'ana@shop.test');
      expect(data).toHaveLength(2);
      await supabase.from('orders').insert({ email: 'ana@shop.test' });
      await supabase.from('orders').upsert({ email: 'ana@shop.test' });
      await supabase.from('orders').update({ paid: true }).eq('id', 1);
      await supabase.from('orders').delete().eq('id', 1);
      await supabase.schema('billing').rpc('total', { email: 'ana@shop.test' });
    });
    const spans = await segmentsSent(sdk.ingest);
    const queries = spans.filter((span) => attribute(span, 'sentry.origin') === 'auto.db.supabase');
    expect(queries.map(({ name }) => name)).toEqual([
      'select orders',
      'insert orders',
      'upsert orders',
      'update orders',
      'delete orders',
      'rpc total',
    ]);
    const [select] = queries;
    expect(attribute(select, 'sentry.op')).toBe('db');
    expect(attribute(select, 'db.system.name')).toBe('postgresql');
    expect(attribute(select, 'db.collection.name')).toBe('orders');
    expect(attribute(select, 'db.namespace')).toBe('public');
    expect(attribute(select, 'db.operation.name')).toBe('select');
    expect(attribute(select, 'db.response.returned_rows')).toBe(2);
    expect(attribute(select, 'server.address')).toBe(new URL(origin).hostname);
    expect(attribute(queries.at(-1), 'db.namespace')).toBe('billing');
    expect(tree(spans).slice(0, 3)).toEqual([
      'http.server request',
      '  db select orders',
      '    http.client GET 127.0.0.1',
    ]);
    expect(queries.map(({ attributes }) => JSON.stringify(attributes)).join()).not.toMatch(/ana/);
  });

  it('sends the error of a query and of a sign in, which the app still gets', async () => {
    const { supabase } = await connect();
    sdk.init();
    Probara.instrumentSupabaseClient(supabase);
    Probara.instrumentSupabaseClient(supabase);
    await inRequest(async () => {
      const { error } = await supabase.from('taken').insert({ email: 'ana@shop.test' });
      expect(error?.code).toBe('23505');
      const login = await supabase.auth.signInWithPassword({ email: 'a@b.test', password: 'pass' });
      expect(login.error?.message).toBe('wrong password');
    });
    const [taken, login, ...others] = await eventsSent(sdk.ingest, 2);
    expect(others).toEqual([]);
    expect(taken?.exception?.values.at(-1)).toMatchObject({
      value: 'duplicate key value',
      mechanism: { type: 'auto.db.supabase.postgres', handled: false },
    });
    expect(taken?.contexts?.['supabase']).toEqual({ code: '23505' });
    expect(login?.exception?.values.at(-1)?.mechanism).toMatchObject({
      type: 'auto.db.supabase.auth',
    });
    expect(login?.breadcrumbs?.values).toContainEqual(
      expect.objectContaining({ category: 'db.insert', message: 'insert taken' }),
    );
    const told = [taken, login].map((event) => [event?.contexts, event?.breadcrumbs]);
    expect(JSON.stringify(told)).not.toMatch(/ana@shop|pass"/);
    const spans = await segmentsSent(sdk.ingest);
    const failed = spans.filter((span) => attribute(span, 'sentry.op') === 'db');
    expect(failed.map(({ name, status }) => [name, status])).toEqual([
      ['insert taken', 'error'],
      ['auth.signInWithPassword', 'error'],
    ]);
    expect(attribute(failed[0], 'error.type')).toBe('23505');
    expect(attribute(failed[0], 'db.response.status_code')).toBe('23505');
    expect(JSON.stringify(spans)).not.toContain('duplicate key value');
  });

  it('sends filters and bodies when asked', async () => {
    const { supabase } = await connect();
    sdk.init({
      integrations: [
        Probara.supabaseIntegration({ supabaseClient: supabase, sendOperationData: true }),
      ],
    });
    await inRequest(async () => {
      await supabase.from('orders').update({ paid: true }).eq('id', 1);
    });
    const spans = await segmentsSent(sdk.ingest);
    const update = spans.find(({ name }) => name === 'update orders');
    expect(attribute(update, 'db.query')).toEqual(['id=eq.1']);
    expect(attribute(update, 'db.body')).toBe('{"paid":true}');
  });
});
