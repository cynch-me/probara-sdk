/** The spans of mysql and mysql2, against the MySQL server mysql2 exports. */
import mysql from 'mysql';
import mysql2 from 'mysql2';
import mysql2Legacy from 'mysql2legacy';
import { beforeEach, describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startMysql, type FakeMysql } from '../../test/servers/mysql.js';
import { attribute, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();
let server: FakeMysql;
beforeEach(async () => {
  server = await startMysql();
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

const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);

interface Queryable {
  query(sql: string, values: unknown[], callback: (error: unknown, rows: unknown) => void): unknown;
  end(callback?: () => void): void;
}

interface Library {
  createPool(options: object): unknown;
  createConnection(options: object): unknown;
}

describe.each<[name: string, origin: string, library: unknown]>([
  ['mysql', 'auto.db.mysql', mysql],
  ['mysql2', 'auto.db.mysql2', mysql2],
  ['mysql2 before it published its work', 'auto.db.mysql2', mysql2Legacy],
])('%s', (_name, origin, exported) => {
  const library = exported as Library;
  const openPool = (): Queryable => {
    const pool = library.createPool(connection()) as Queryable;
    sdk.after(
      () =>
        new Promise<void>((resolve) => {
          pool.end(resolve);
        }),
    );
    return pool;
  };
  const query = (on: Queryable, sql: string, values: unknown[] = []) =>
    new Promise<unknown>((resolve, reject) => {
      on.query(sql, values, (error, rows) => {
        if (error === null || error === undefined) resolve(rows);
        else reject(error instanceof Error ? error : new Error('refused', { cause: error }));
      });
    });

  it('records each query of a pool, without its values', async () => {
    sdk.init();
    const pool = openPool();
    const rows = await inRequest(() =>
      query(pool, "SELECT * FROM users WHERE email = ? AND role = 'admin'", ['ada@example.com']),
    );
    expect(rows).toEqual([{ id: 1 }]);
    const spans = await segmentsSent(sdk.ingest);
    const span = spans.find(({ name }) => name === 'SELECT users');
    expect(tree(spans)).toEqual(['test request', '  db SELECT users']);
    const attributes = Object.fromEntries(
      Object.entries(span?.attributes ?? {}).map(([key, value]) => [key, value?.value]),
    );
    expect(attributes).toMatchObject({
      'sentry.origin': origin,
      'db.system.name': 'mysql',
      'db.namespace': 'shop',
      'db.query.text': 'SELECT * FROM users WHERE email = ? AND role = ?',
      'db.query.summary': 'SELECT users',
      'db.response.returned_rows': 1,
      'server.address': '127.0.0.1',
      'server.port': server.port,
    });
    const sent = JSON.stringify(spans);
    for (const secret of ['ada@example.com', 'admin', 'hunter2'])
      expect(sent).not.toContain(secret);
  });

  it('runs callbacks in the scope of who made the query, and tells what failed', async () => {
    sdk.init();
    const pool = openPool();
    await inRequest(
      () =>
        new Promise<void>((resolve) => {
          pool.query('SELECT 1 FROM a', [], () => {
            pool.query('SELECT 2 FROM broken', [], (error) => {
              expect(error).toMatchObject({ errno: 1146 });
              Probara.startSpan({ name: 'after', op: 'test' }, () => undefined);
              resolve();
            });
          });
        }),
    );
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db SELECT a',
      '  db SELECT broken',
      '  test after',
    ]);
    const failed = spans.find(({ name }) => name === 'SELECT broken');
    expect(failed?.status).toBe('error');
    expect(attribute(failed, 'db.response.status_code')).toBeDefined();
  });

  it('follows a query without callback until it ends', async () => {
    sdk.init();
    const single = library.createConnection(connection()) as {
      query(sql: string): NodeJS.EventEmitter;
      end(): void;
    };
    sdk.after(() => {
      single.end();
    });
    const rows: unknown[] = [];
    await inRequest(
      () =>
        new Promise((resolve) => {
          single
            .query('SELECT * FROM events')
            .on('result', (row) => rows.push(row))
            .on('end', resolve);
        }),
    );
    expect(rows).toEqual([{ id: 1 }]);
    expect(tree(await segmentsSent(sdk.ingest))).toEqual(['test request', '  db SELECT events']);
  });
});

describe('the promises of mysql2', () => {
  it.each([
    ['mysql2', mysql2],
    ['mysql2legacy', mysql2Legacy],
  ])('record the queries of %s', async (_name, library) => {
    sdk.init();
    const pool = library.createPool(connection()).promise();
    sdk.after(() => pool.end());
    const [rows] = await inRequest(() => pool.query('SELECT * FROM users WHERE id = ?', [7]));
    expect(rows).toEqual([{ id: 1 }]);
    await expect(pool.query('SELECT 1 FROM broken')).rejects.toMatchObject({ errno: 1146 });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toContain('  db SELECT users');
  });
});
