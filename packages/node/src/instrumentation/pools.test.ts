/** The spans of what waits before a query: generic-pool, dataloader, lru-memoizer and knex. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import DataLoader from 'dataloader';
import { createPool } from 'generic-pool';
import knex from 'knex';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startPostgres } from '../../test/servers/postgres.js';
import { attribute, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const load = createRequire(import.meta.url);
const sdk = sdkFixture();
const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);

describe('generic-pool', () => {
  it('records how long a resource is waited for', async () => {
    sdk.init();
    const pool = createPool(
      { create: () => Promise.resolve({ id: 1 }), destroy: () => Promise.resolve() },
      { max: 1 },
    );
    await inRequest(async () => {
      const resource = await pool.acquire();
      expect(resource).toEqual({ id: 1 });
      await pool.release(resource);
    });
    expect(tree(await segmentsSent(sdk.ingest))).toEqual([
      'test request',
      '  db generic-pool.acquire',
    ]);
  });
});

describe('dataloader', () => {
  it('links each batch to the loads it answers', async () => {
    sdk.init();
    const loader = new DataLoader<number, string>(
      (keys) => {
        Probara.startSpan({ name: 'query', op: 'test' }, () => undefined);
        return Promise.resolve(
          keys.map((key) => (key === 3 ? new Error('no three') : `#${String(key)}`)),
        );
      },
      { name: 'users' },
    );
    await inRequest(async () => {
      const first = loader.load(1);
      const again = loader.load(1);
      expect(await Promise.all([first, again, loader.load(2)])).toEqual(['#1', '#1', '#2']);
      await expect(loader.load(3)).rejects.toThrow('no three');
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans).filter((line) => line.includes('batch') || line.includes('query'))).toEqual([
      '  function dataloader.batch users',
      '    test query',
      '  function dataloader.batch users',
      '    test query',
    ]);
    const batch = spans.find(({ name }) => name === 'dataloader.batch users') as unknown as {
      links: { span_id: string }[];
    };
    const loads = spans.filter(({ name }) => name === 'dataloader.load users');
    expect(loads).toHaveLength(4);
    expect(batch.links.map((link) => link.span_id)).toEqual(
      expect.arrayContaining([loads[0]?.span_id, loads[2]?.span_id]),
    );
    expect(loads.filter(({ status }) => status === 'error')).toHaveLength(1);
  });
});

describe('lru-memoizer', () => {
  it('calls back in the scope of each caller, even those that waited for the load of another', async () => {
    sdk.init();
    type Memoized = (key: string, callback: (error: unknown, value: string) => void) => void;
    const memoize = load('lru-memoizer') as (options: object) => Memoized;
    const memoized = memoize({
      load: (key: string, callback: (error: unknown, value: string) => void) => {
        setTimeout(callback, 5, null, `value of ${key}`);
      },
      hash: (key: string) => key,
      max: 10,
    });
    const ask = (name: string) =>
      Probara.startSpan(
        { name, op: 'test' },
        () =>
          new Promise<void>((resolve) => {
            memoized('a', (_error, value) => {
              expect(value).toBe('value of a');
              Probara.startSpan({ name: `after ${name}`, op: 'test' }, () => undefined);
              resolve();
            });
          }),
      );
    await Promise.all([ask('first'), ask('second')]);
    const spans = await segmentsSent(sdk.ingest, 2);
    const names = new Map(spans.map((span) => [span.span_id, span.name]));
    const parentOf = (name: string) =>
      names.get(spans.find((span) => span.name === name)?.parent_span_id ?? '');
    expect(parentOf('after first')).toBe('first');
    expect(parentOf('after second')).toBe('second');
  });
});

describe('knex', () => {
  it('records its queries around those of the driver, when added', async () => {
    const server = await startPostgres();
    sdk.init({
      integrations: [
        Probara.knexIntegration(),
        Probara.postgresIntegration({ ignoreConnectSpans: true }),
      ],
    });
    const db = knex({
      client: 'pg',
      version: '17.0',
      connection: {
        host: '127.0.0.1',
        port: server.port,
        user: 'app',
        password: 'hunter2',
        database: 'shop',
      },
    });
    sdk.after(async () => {
      await db.destroy();
      server.close();
    });
    const storage = new AsyncLocalStorage<string>();
    await inRequest(() =>
      storage.run('kept', async () => {
        const query = db('users').where({ email: 'ada@example.com' });
        expect(await query).toEqual([{ id: 1 }]);
        expect(storage.getStore()).toBe('kept');
        await expect(db('broken')).rejects.toMatchObject({ code: '42P01' });
      }),
    );
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db SELECT users',
      '    db SELECT users',
      '  db SELECT broken',
      '    db SELECT broken',
    ]);
    const span = spans.find((one) => attribute(one, 'sentry.origin') === 'auto.db.knex');
    expect(attribute(span, 'db.system.name')).toBe('postgresql');
    expect(attribute(span, 'db.namespace')).toBe('shop');
    expect(attribute(span, 'server.port')).toBe(server.port);
    expect(JSON.stringify(spans)).not.toMatch(/ada@example|hunter2/);
  });
});
