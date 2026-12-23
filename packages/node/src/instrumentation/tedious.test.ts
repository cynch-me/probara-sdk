/** The spans of tedious, against a server that speaks the protocol of SQL Server. */
import { Connection, Request, TYPES } from 'tedious';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startSqlServer } from '../../test/servers/tds.js';
import { attribute, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

async function open(): Promise<{ connection: Connection; port: number }> {
  const server = await startSqlServer();
  const connection = new Connection({
    server: '127.0.0.1',
    authentication: { type: 'default', options: { userName: 'app', password: 'hunter2' } },
    options: { port: server.port, database: 'shop', encrypt: false, trustServerCertificate: true },
  });
  sdk.after(() => {
    connection.close();
    server.close();
  });
  await new Promise<void>((resolve, reject) => {
    connection.connect((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });
  return { connection, port: server.port };
}

describe('tedious', () => {
  it('records each request, without its values, and runs callbacks in the scope of who made it', async () => {
    sdk.init();
    const { connection, port } = await open();
    await Probara.startSpan(
      { name: 'request', op: 'test' },
      () =>
        new Promise<void>((resolve) => {
          const failing = new Request('SELECT 1 FROM broken', (error) => {
            expect(error).toMatchObject({ code: 'EREQUEST', number: 208 });
            Probara.startSpan({ name: 'after', op: 'test' }, () => undefined);
            resolve();
          });
          const request = new Request(
            "SELECT * FROM users WHERE email = @email AND role = 'admin'",
            (error, rowCount) => {
              expect(error).toBeFalsy();
              expect(rowCount).toBe(1);
              connection.execSqlBatch(failing);
            },
          );
          request.addParameter('email', TYPES.NVarChar, 'ada@example.com');
          connection.execSql(request);
        }),
    );
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db SELECT users',
      '  db SELECT broken',
      '  test after',
    ]);
    const span = spans.find(({ name }) => name === 'SELECT users');
    expect(attribute(span, 'sentry.origin')).toBe('auto.db.tedious');
    expect(attribute(span, 'db.system.name')).toBe('microsoft.sql_server');
    expect(attribute(span, 'db.namespace')).toBe('shop');
    expect(attribute(span, 'db.user')).toBe('app');
    expect(attribute(span, 'server.port')).toBe(port);
    expect(attribute(span, 'db.response.returned_rows')).toBe(1);
    expect(attribute(span, 'db.query.text')).toBe(
      'SELECT * FROM users WHERE email = @email AND role = ?',
    );
    const failed = spans.find(({ name }) => name === 'SELECT broken');
    expect(failed?.status).toBe('error');
    expect(attribute(failed, 'db.response.status_code')).toBe('208');
    expect(JSON.stringify(spans)).not.toMatch(/ada@example|admin|hunter2/);
  });

  it('names the calls to procedures', async () => {
    sdk.init();
    const { connection } = await open();
    await Probara.startSpan(
      { name: 'request', op: 'test' },
      () =>
        new Promise<void>((resolve) => {
          connection.callProcedure(
            new Request('add_user', () => {
              resolve();
            }),
          );
        }),
    );
    expect(tree(await segmentsSent(sdk.ingest))).toEqual(['test request', '  db EXECUTE add_user']);
  });
});
