/** The spans of postgres.js and of the driver of Neon, against a server that speaks the protocol. */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import postgres from 'postgres';
import { beforeEach, describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startPostgres, type FakePostgres } from '../../test/servers/postgres.js';
import { attribute, elsewhere, listen, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const load = createRequire(import.meta.url);
const postgres3 = load('postgres3') as typeof postgres;
const { neon, Client, neonConfig, Pool } = load(
  '@neondatabase/serverless',
) as typeof import('@neondatabase/serverless');

const sdk = sdkFixture();
let server: FakePostgres;
beforeEach(async () => {
  server = await startPostgres();
  sdk.after(() => {
    server.close();
  });
});

const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);

describe.each([
  ['postgres.js', postgres],
  ['postgres.js before it published its work', postgres3],
])('%s', (_name, library) => {
  const open = () => {
    const sql = library({
      host: '127.0.0.1',
      port: server.port,
      user: 'app',
      password: 'hunter2',
      database: 'shop',
      max: 1,
      fetch_types: false,
    });
    sdk.after(() => sql.end({ timeout: 0 }));
    return sql;
  };

  it('records each query once, without its values', async () => {
    sdk.init({ integrations: [Probara.postgresJsIntegration({ ignoreConnectSpans: true })] });
    const sql = open();
    const query = sql`SELECT * FROM users WHERE email = ${'ada@example.com'} AND role = 'admin'`;
    const rows = await inRequest(async () => {
      await query;
      return query;
    });
    expect([...rows]).toEqual([{ id: 1 }]);
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual(['test request', '  db SELECT users']);
    const span = spans.find(({ name }) => name === 'SELECT users');
    expect(attribute(span, 'db.query.text')).toBe(
      'SELECT * FROM users WHERE email = $1 AND role = ?',
    );
    expect(attribute(span, 'db.system.name')).toBe('postgresql');
    expect(attribute(span, 'sentry.origin')).toBe('auto.db.postgresjs');
    expect(attribute(span, 'db.response.returned_rows')).toBe(1);
    expect(JSON.stringify(spans)).not.toMatch(/ada@example|admin|hunter2/);
  });

  it('tells what failed and leaves the error as it is', async () => {
    sdk.init();
    const sql = open();
    await expect(inRequest(async () => sql`SELECT 1 FROM broken`)).rejects.toMatchObject({
      code: '42P01',
    });
    const spans = await segmentsSent(sdk.ingest);
    const span = spans.find(({ name }) => name === 'SELECT broken');
    expect(span?.status).toBe('error');
    expect(attribute(span, 'db.response.status_code')).toBe('42P01');
  });
});

describe('a client of a bundled server', () => {
  const ask = async (library: typeof postgres) => {
    const sql = Probara.instrumentPostgresJs(
      library({
        host: '127.0.0.1',
        port: server.port,
        user: 'app',
        database: 'shop',
        max: 1,
        fetch_types: false,
      }),
    );
    sdk.after(() => sql.end({ timeout: 0 }));
    expect(Probara.instrumentPostgresJs(sql)).toBe(sql);
    await inRequest(async () => {
      expect([...(await sql`SELECT * FROM users WHERE id = ${7}`)]).toEqual([{ id: 1 }]);
      await sql.begin(async (transaction) => transaction`SELECT * FROM teams`);
    });
    return tree(await segmentsSent(sdk.ingest)).filter((line) => line.includes('SELECT'));
  };

  it('records its queries when the SDK did not see the library', async () => {
    sdk.init({ integrations: (all) => all.filter(({ name }) => name !== 'PostgresJs') });
    expect(await ask(postgres3)).toEqual(['  db SELECT users', '  db SELECT teams']);
  });

  it.each([
    ['postgres.js', postgres],
    ['postgres.js before it published its work', postgres3],
  ])('records its queries once when it did: %s', async (_name, library) => {
    sdk.init({ integrations: [Probara.postgresJsIntegration({ ignoreConnectSpans: true })] });
    expect(await ask(library)).toEqual(['  db SELECT users', '  db SELECT teams']);
  });
});

/** A WebSocket as the driver of Neon opens it, which goes straight to the server. */
class Tunnel extends EventTarget {
  binaryType = 'arraybuffer';
  readyState = 0;
  readonly #socket = connect(server.port, '127.0.0.1');

  constructor() {
    super();
    this.#socket.on('connect', () => {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
    this.#socket.on('data', (data) => {
      this.dispatchEvent(new MessageEvent('message', { data: new Uint8Array(data).buffer }));
    });
    this.#socket.on('close', () => this.dispatchEvent(new Event('close')));
  }

  send(data: Uint8Array): void {
    this.#socket.write(data);
  }

  close(): void {
    this.#socket.destroy();
  }
}

describe('the driver of Neon', () => {
  const url = 'postgresql://app:hunter2@db.example.com/shop';

  it('records the queries of its clients and pools', async () => {
    sdk.init();
    neonConfig.webSocketConstructor = Tunnel;
    neonConfig.pipelineConnect = false;
    const client = new Client(url);
    await client.connect();
    const pool = new Pool({ connectionString: url });
    pool.on('error', () => undefined);
    client.on('error', () => undefined);
    sdk.after(async () => {
      await client.end();
      await pool.end();
    });
    await inRequest(async () => {
      expect((await client.query('SELECT * FROM users WHERE id = $1', [7])).rowCount).toBe(1);
      expect((await pool.query('SELECT * FROM teams')).rowCount).toBe(1);
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db SELECT users',
      '  db neon-pool.connect',
      '    db neon.connect',
      '  db SELECT teams',
    ]);
    expect(JSON.stringify(spans)).not.toContain('hunter2');
  });

  it('records the queries over HTTP each time they are made', async () => {
    sdk.init();
    const http = await listen(
      elsewhere(
        createServer((_request, response) => {
          response.end(
            JSON.stringify({
              command: 'SELECT',
              rowCount: 1,
              rowAsArray: true,
              fields: [{ name: 'id', dataTypeID: 23 }],
              rows: [['1']],
            }),
          );
        }),
      ),
    );
    sdk.after(() => {
      http.close();
    });
    neonConfig.fetchEndpoint = () => http.origin;
    const sql = neon(url);
    const rows = await inRequest(() => sql`SELECT * FROM users WHERE email = ${'ada@example.com'}`);
    expect(rows).toEqual([{ id: 1 }]);
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db SELECT users',
      '    http.client POST 127.0.0.1',
    ]);
    const span = spans.find(({ name }) => name === 'SELECT users');
    expect(attribute(span, 'db.query.text')).toBe('SELECT * FROM users WHERE email = $1');
    expect(JSON.stringify(spans)).not.toMatch(/ada@example|hunter2/);
  });
});
