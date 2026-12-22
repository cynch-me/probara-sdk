/** The spans of pg and pg-pool, against a server that speaks the protocol of PostgreSQL. */
import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startPostgres, type FakePostgres } from '../../test/servers/postgres.js';
import { attribute, eventsSent, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();
let server: FakePostgres;
beforeEach(async () => {
  server = await startPostgres();
  sdk.after(() => {
    server.close();
  });
});

const connection = () => ({
  host: '127.0.0.1',
  port: server.port,
  user: 'app',
  password: 'hunter2',
  database: 'shop',
});

function openPool(options: pg.PoolConfig = {}): pg.Pool {
  const pool = new pg.Pool({ ...connection(), ...options });
  sdk.after(() => pool.end());
  return pool;
}

const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);

describe('pg', () => {
  it('records each query, without its values', async () => {
    sdk.init();
    const pool = openPool();
    const { rows } = await inRequest(() =>
      pool.query("SELECT * FROM users WHERE email = $1 AND role = 'admin'", ['ada@example.com']),
    );
    expect(rows).toEqual([{ id: 1 }]);
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db pg-pool.connect',
      '    db pg.connect',
      '  db SELECT users',
    ]);
    const query = spans.find((span) => span.name === 'SELECT users');
    expect(
      Object.fromEntries(
        Object.entries(query?.attributes ?? {}).map(([key, value]) => [key, value?.value]),
      ),
    ).toMatchObject({
      'sentry.origin': 'auto.db.postgres',
      'sentry.kind': 'client',
      'db.system.name': 'postgresql',
      'db.namespace': 'shop',
      'db.user': 'app',
      'db.query.text': 'SELECT * FROM users WHERE email = $1 AND role = ?',
      'db.query.summary': 'SELECT users',
      'db.operation.name': 'SELECT',
      'db.collection.name': 'users',
      'db.connection_string': `postgresql://127.0.0.1:${String(server.port)}/shop`,
      'db.response.returned_rows': 1,
      'server.address': '127.0.0.1',
      'server.port': server.port,
    });
    const sent = JSON.stringify(spans);
    for (const secret of ['ada@example.com', 'admin', 'hunter2'])
      expect(sent).not.toContain(secret);
  });

  it('keeps the scope, this, results and errors of callbacks', async () => {
    sdk.init();
    const client = new pg.Client(connection());
    sdk.after(() => client.end());
    await client.connect();
    const storage = new AsyncLocalStorage<string>();
    await inRequest(
      () =>
        new Promise<void>((resolve) => {
          client.query({ text: 'SELECT 1 FROM a' }, (error, result) => {
            expect(error).toBeFalsy();
            expect(result.rows).toEqual([{ id: 1 }]);
            storage.run('callback', () => {
              const query = client.query.bind(client) as unknown as (
                ...args: [string, unknown[], (failure: unknown) => void]
              ) => unknown;
              const returned = query('SELECT 2 FROM broken', [], (failure) => {
                expect(failure).toMatchObject({ code: '42P01' });
                resolve();
              });
              expect(returned).toBeUndefined();
            });
          });
        }),
    );
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual(['test request', '  db SELECT a', '  db SELECT broken']);
    const failed = spans.find((span) => span.name === 'SELECT broken');
    expect(failed?.status).toBe('error');
    expect(attribute(failed, 'db.response.status_code')).toBe('42P01');
  });

  it('rejects with the error of the library, linked to nothing by itself', async () => {
    sdk.init();
    const pool = openPool();
    const failure: unknown = await inRequest(() => pool.query('SELECT 1 FROM broken')).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(pg.DatabaseError);
    await segmentsSent(sdk.ingest);
    expect(sdk.ingest.events()).toEqual([]);
    Probara.captureException(failure);
    expect(await eventsSent(sdk.ingest)).toHaveLength(1);
  });

  it('follows a query that is an emitter of its own', async () => {
    sdk.init();
    const client = new pg.Client(connection());
    sdk.after(() => client.end());
    await client.connect();
    await inRequest(async () => {
      const query = new pg.Query('SELECT * FROM events');
      expect(client.query(query)).toBe(query);
      await new Promise((resolve) =>
        (query as unknown as NodeJS.EventEmitter).once('end', resolve),
      );
    });
    expect(tree(await segmentsSent(sdk.ingest))).toEqual(['test request', '  db SELECT events']);
  });

  it('records no connection when told, nor any query outside a span', async () => {
    sdk.init({ integrations: [Probara.postgresIntegration({ ignoreConnectSpans: true })] });
    const pool = openPool();
    await pool.query('SELECT 1 FROM outside');
    await inRequest(() => pool.query('SELECT 1 FROM t'));
    expect(tree(await segmentsSent(sdk.ingest))).toEqual(['test request', '  db SELECT t']);
  });

  it('works as always when the options of the app throw, and once the SDK is closed', async () => {
    const fail = () => {
      throw new Error('broken option');
    };
    sdk.init({ beforeSendSpan: fail, ignoreSpans: [/x/] });
    const pool = openPool();
    expect((await inRequest(() => pool.query('SELECT 1 FROM t'))).rowCount).toBe(1);
    await Probara.close();
    expect((await pool.query('SELECT 1 FROM t')).rowCount).toBe(1);
  });
});
