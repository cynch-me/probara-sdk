/**
 * The built package in processes of their own, as an app runs it: which libraries it sees from ES
 * modules and from CommonJS, with and without the register entry, and what it says when it cannot.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsdown';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startIngest, type FakeIngest } from '../test/ingest.js';
import { startModels } from '../test/servers/models.js';
import { startPostgres } from '../test/servers/postgres.js';
import { logsSent, spansOf, tree } from '../test/spans.js';

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const LIBRARIES = [
  'express',
  'graphql16',
  'hono',
  'koa',
  '@hono/node-server',
  'postgres3',
  '@neondatabase/serverless',
  'pino',
  'openai',
  'ai5',
  '@modelcontextprotocol/sdk',
  '@langchain/core',
  'zod',
];
let app: string;
let ingest: FakeIngest;

beforeAll(async () => {
  app = mkdtempSync(join(tmpdir(), 'probara-node-register-'));
  const installed = join(app, 'node_modules/@probara/node');
  mkdirSync(installed, { recursive: true });
  cpSync(join(PACKAGE, 'package.json'), join(installed, 'package.json'));
  await build({
    cwd: PACKAGE,
    outDir: join(installed, 'dist'),
    dts: false,
    logLevel: 'silent',
  });
  for (const scope of [
    '@hono',
    '@neondatabase',
    '@ai-sdk',
    '@modelcontextprotocol',
    '@langchain',
  ]) {
    mkdirSync(join(app, 'node_modules', scope));
  }
  for (const library of LIBRARIES) {
    symlinkSync(join(PACKAGE, 'node_modules', library), join(app, 'node_modules', library), 'dir');
  }
  mkdirSync(join(app, 'old/node_modules'), { recursive: true });
  symlinkSync(join(PACKAGE, 'node_modules/pino8'), join(app, 'old/node_modules/pino'), 'dir');
}, 60_000);

afterAll(() => {
  rmSync(app, { recursive: true, force: true });
});

beforeEach(async () => {
  ingest = await startIngest();
});

afterEach(() => ingest.close());

async function run(
  file: string,
  code: string,
  args: string[] = [],
  options = 'tracesSampleRate: 1',
): Promise<{ output: string; spans: string[] }> {
  const path = join(app, file);
  writeFileSync(path, code.replace('OPTIONS', `dsn: process.env.DSN, ${options}`));
  const child = spawn(process.execPath, [...args, path], {
    cwd: app,
    env: { ...process.env, DSN: ingest.dsn, NODE_OPTIONS: '' },
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  await new Promise((resolve) => child.once('close', resolve));
  return { output, spans: tree(spansOf(ingest)) };
}

const REGISTER = ['--import', '@probara/node/register'];

/** Serves `listener`, asks it for `/items/7`, prints the answer and ends. */
const ASK = `
  const server = http.createServer(listener).listen(0, '127.0.0.1', () => {
    http.get({ port: server.address().port, path: '/items/7', agent: false }, (response) => {
      response.setEncoding('utf8').on('data', (text) => console.log(text));
      response.on('end', async () => {
        server.close();
        await Probara.close();
      });
    });
  });
`;

const HONO = `
  import http from 'node:http';
  import * as Probara from '@probara/node';
  import { getRequestListener } from '@hono/node-server';
  import { Hono } from 'hono';
  Probara.init({ OPTIONS });
  const app = new Hono();
  app.get('/items/:id', (context) => context.text('item ' + context.req.param('id')));
  const listener = getRequestListener(app.fetch);
  ${ASK}
`;

describe('the register entry', () => {
  it('sees the ES modules an app imports, in the order it imports them', async () => {
    const { output, spans } = await run('hono.mjs', HONO, REGISTER);
    expect(output).toBe('item 7\n');
    expect(spans).toEqual(['http.server GET /items/:id', '  handler /items/:id']);
  });

  it('sees databases that are ES modules, minified ones too', async () => {
    const database = await startPostgres();
    const { output, spans } = await run(
      'databases.mjs',
      `
        import http from 'node:http';
        import { neon, neonConfig } from '@neondatabase/serverless';
        import * as Probara from '@probara/node';
        import postgres from 'postgres3';
        Probara.init({ OPTIONS });
        const answer = { fields: [], rows: [], command: 'DELETE', rowCount: 2 };
        const server = http.createServer((_request, response) => response.end(JSON.stringify(answer)));
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        neonConfig.fetchEndpoint = () => 'http://127.0.0.1:' + server.address().port;
        const overHttp = neon('postgres://app:hunter2@db.example.com/shop');
        const sql = postgres({ host: '127.0.0.1', port: ${String(database.port)}, fetch_types: false });
        await Probara.startSpan({ name: 'request', op: 'test' }, async () => {
          console.log((await sql` +
        '`SELECT * FROM users WHERE id = 1`' +
        `).length);
          await overHttp.query('DELETE FROM carts');
        });
        await sql.end({ timeout: 0 });
        server.close();
        await Probara.close();
      `,
      REGISTER,
    );
    database.close();
    expect(output).toBe('1\n');
    expect(spans).toContain('  db SELECT users');
    expect(spans).toContain('  db DELETE carts');
  });

  it('sees the libraries of AI agents and MCP servers, as ES modules and with require', async () => {
    const server = await startModels();
    const body = `
      Probara.init({ OPTIONS });
      const client = new OpenAI({ apiKey: 'test', baseURL: '${server.origin}/v1', maxRetries: 0 });
      const model = 'gpt-test';
      const local = {
        specificationVersion: 'v2',
        provider: 'local.chat',
        modelId: 'small',
        supportedUrls: {},
        doGenerate: async () => ({
          content: [{ type: 'text', text: 'hi' }],
          finishReason: 'stop',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          warnings: [],
        }),
      };
      const say = tool(async () => 'said', { name: 'say', schema: z.object({}) });
      const server = new McpServer({ name: 'notes', version: '1.0.0' });
      server.registerTool('ping', {}, async () => ({ content: [] }));
      const caller = new Client({ name: 'tester', version: '1.0.0' });
      const [near, far] = InMemoryTransport.createLinkedPair();
      (async () => {
        await Promise.all([server.connect(far), caller.connect(near)]);
        await Probara.startSpan({ name: 'request', op: 'test' }, async () => {
          await client.chat.completions.create({ model, messages: [{ role: 'user', content: 'hi' }] });
          await generateText({ model: local, prompt: 'hi' });
          await say.invoke({});
          await caller.callTool({ name: 'ping' });
        });
        await caller.close();
        await Probara.close();
      })();
    `;
    const names: [string, string][] = [
      ['* as Probara', '@probara/node'],
      ['OpenAI', 'openai'],
      ['{ generateText }', 'ai5'],
      ['{ tool }', '@langchain/core/tools'],
      ['{ z }', 'zod'],
      ['{ Client }', '@modelcontextprotocol/sdk/client/index.js'],
      ['{ InMemoryTransport }', '@modelcontextprotocol/sdk/inMemory.js'],
      ['{ McpServer }', '@modelcontextprotocol/sdk/server/mcp.js'],
    ];
    const imports = names.map(([what, from]) => `import ${what} from '${from}';`).join('\n');
    const requires = names
      .map(([what, from]) => `const ${what.replace('* as ', '')} = require('${from}');`)
      .join('\n');
    for (const [file, code] of [
      ['agents.mjs', imports],
      ['agents.cjs', requires],
    ] as const) {
      ingest.received.length = 0;
      const { output, spans } = await run(file, `${code}\n${body}`, REGISTER);
      expect(output).toBe('');
      for (const span of [
        '  gen_ai.chat chat gpt-test',
        '  gen_ai.invoke_agent invoke_agent',
        '    gen_ai.chat chat small',
        '  gen_ai.execute_tool execute_tool say',
        '  mcp.server tools/call ping',
      ]) {
        expect(spans).toContain(span);
      }
    }
    server.close();
  });

  it('works with require too', async () => {
    const { output, spans } = await run(
      'koa.cjs',
      `
        const http = require('node:http');
        const Koa = require('koa');
        const Probara = require('@probara/node');
        Probara.init({ OPTIONS });
        const app = new Koa().use(async function answer(context) { context.body = 'item'; });
        const listener = app.callback();
        ${ASK}
      `,
      ['-r', '@probara/node/register'],
    );
    expect(output).toBe('item\n');
    expect(spans.map((span) => span.trim())).toContain('middleware answer');
  });
});

describe('without the register entry', () => {
  it('warns once about the libraries it cannot see, and records the rest', async () => {
    const { output, spans } = await run('early.mjs', HONO);
    expect(output.match(/\[probara\]/g)).toHaveLength(1);
    expect(output).toContain('[probara] hono was loaded before the SDK');
    expect(output).toContain('node --import @probara/node/register');
    expect(spans).toEqual(['http.server GET']);
  });

  it('sees Pino once it publishes its logs, and warns about one before that, traced or not', async () => {
    const code = `
      import pino from 'pino';
      import * as Probara from '@probara/node';
      Probara.init({ OPTIONS });
      pino({ base: null, timestamp: false }).info('paid');
      await Probara.close();
    `;
    const options = 'integrations: [Probara.pinoIntegration()]';
    const { output } = await run('pino.mjs', code, [], options);
    expect(output).toBe('{"level":30,"msg":"paid"}\n');
    expect((await logsSent(ingest, 1)).map(({ body }) => body)).toEqual(['paid']);
    const old = await run('old/pino.mjs', code, [], options);
    expect(old.output).toContain('[probara] pino was loaded before the SDK');
    const registered = await run('old/pino.mjs', code, REGISTER, options);
    expect(registered.output).toBe(output);
    expect(await logsSent(ingest, 2)).toHaveLength(2);
  });

  it('says nothing when it does not trace, or when the integration is off', async () => {
    const untraced = await run('untraced.mjs', HONO, [], 'debug: false');
    expect(untraced.output).toBe('item 7\n');
    const off = await run(
      'off.mjs',
      HONO,
      [],
      "tracesSampleRate: 1, integrations: (all) => all.filter(({ name }) => name !== 'Hono')",
    );
    expect(off.output).toBe('item 7\n');
  });

  it('sees CommonJS libraries an ES module imported before it', async () => {
    const { output, spans } = await run(
      'express.mjs',
      `
        import http from 'node:http';
        import express from 'express';
        import * as Probara from '@probara/node';
        Probara.init({ OPTIONS });
        const listener = express();
        listener.get('/items/:id', (request, response) => response.send('item'));
        ${ASK}
      `,
    );
    expect(output).toBe('item\n');
    expect(spans.map((span) => span.trim())).toContain('http.server GET /items/:id');
  });

  it('sees what a CommonJS app requires after it, and warns about what it did before', async () => {
    const app = (first: string, second: string) => `
      const http = require('node:http');
      const Probara = require('@probara/node');
      ${first}
      ${second}
      const schema = buildSchema('type Query { item: String }');
      const listener = async (request, response) => {
        const document = parse('{ item }');
        response.end(JSON.stringify(await execute({ schema, document, rootValue: { item: 'pen' } })));
      };
      ${ASK}
    `;
    const start = 'Probara.init({ OPTIONS });';
    const load = "const { buildSchema, parse, execute } = require('graphql16');";
    const late = await run('late.cjs', app(start, load));
    expect(late.output).toBe('{"data":{"item":"pen"}}\n');
    expect(late.spans.map((span) => span.trim())).toContain('graphql GraphQL query');
    const early = await run('early.cjs', app(load, start));
    expect(early.output).toContain('[probara] graphql was loaded before the SDK');
    expect(early.output).toContain('{"data":{"item":"pen"}}\n');
  });
});

describe('a script that is profiled', () => {
  it('sends its profile as it ends, without a call, and still ends', async () => {
    const { output } = await run(
      'profiled.mjs',
      `
        import * as Probara from '@probara/node';
        Probara.init({ OPTIONS });
        Probara.profiler.startProfiler();
        function resizeImages() { const end = Date.now() + 200; while (Date.now() < end); }
        resizeImages();
        console.log('done');
      `,
      [],
      'profileSessionSampleRate: 1, integrations: [Probara.nodeProfilingIntegration()]',
    );
    expect(output).toBe('done\n');
    const chunks = ingest.received
      .flatMap(({ items }) => items)
      .filter(({ header }) => header['type'] === 'profile_chunk');
    expect(chunks).toHaveLength(1);
    const { profile } = JSON.parse(chunks[0]?.payload.toString('utf8') ?? '{}') as {
      profile: { frames: { function: string; module?: string; lineno?: number }[] };
    };
    expect(profile.frames).toContainEqual(
      expect.objectContaining({ function: 'resizeImages', module: 'profiled', lineno: 5 }),
    );
  });
});
