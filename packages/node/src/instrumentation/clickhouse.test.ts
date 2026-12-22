/** The spans of the client of ClickHouse, against a server that answers over HTTP as it does. */
import { createServer } from 'node:http';
import { createClient } from '@clickhouse/client';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, elsewhere, listen, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

async function open() {
  const server = await listen(
    elsewhere(
      createServer((request, response) => {
        let body = request.url ?? '';
        request.on('data', (chunk: Buffer) => (body += chunk.toString()));
        request.on('end', () => {
          if (body.includes('broken')) {
            response.writeHead(404, { 'x-clickhouse-exception-code': '60' });
            response.end('Code: 60. DB::Exception: Unknown table broken. (UNKNOWN_TABLE)');
            return;
          }
          response.setHeader('x-clickhouse-format', 'JSON');
          response.end(JSON.stringify({ data: [{ id: 1 }], rows: 1 }));
        });
      }),
    ),
  );
  const client = createClient({
    url: server.origin,
    username: 'app',
    password: 'hunter2',
    database: 'shop',
    log: { level: 127 },
  });
  sdk.after(async () => {
    await client.close();
    server.close();
  });
  return { client, port: server.port };
}

describe('clickhouse', () => {
  it('records what is asked, without its values', async () => {
    sdk.init();
    const { client, port } = await open();
    await Probara.startSpan({ name: 'request', op: 'test' }, async () => {
      const result = await client.query({
        query: "SELECT * FROM events WHERE id = {id: Int32} AND kind = 'secret'",
        query_params: { id: 7 },
      });
      expect(await result.json()).toMatchObject({ data: [{ id: 1 }] });
      await client.insert({ table: 'events', values: [{ kind: 'secret' }], format: 'JSONEachRow' });
      await client.command({ query: 'CREATE TABLE logs (id Int32) ENGINE = Memory' });
      await expect(client.query({ query: 'SELECT 1 FROM broken' })).rejects.toThrow(
        'Unknown table',
      );
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans).filter((line) => !line.includes('http.client'))).toEqual([
      'test request',
      '  db SELECT events',
      '  db INSERT events',
      '  db CREATE logs',
      '  db SELECT broken',
    ]);
    const span = spans.find(({ name }) => name === 'SELECT events');
    expect(attribute(span, 'sentry.origin')).toBe('auto.db.clickhouse');
    expect(attribute(span, 'db.system.name')).toBe('clickhouse');
    expect(attribute(span, 'db.namespace')).toBe('shop');
    expect(attribute(span, 'server.address')).toBe('127.0.0.1');
    expect(attribute(span, 'server.port')).toBe(port);
    expect(attribute(span, 'db.query.text')).toBe(
      'SELECT * FROM events WHERE id = {id: Int32} AND kind = ?',
    );
    const failed = spans.find(({ name }) => name === 'SELECT broken');
    expect(attribute(failed, 'db.response.status_code')).toBe('60');
    const own = spans.filter((one) => attribute(one, 'sentry.op') === 'db');
    expect(JSON.stringify(own)).not.toMatch(/secret|hunter2/);
  });
});
