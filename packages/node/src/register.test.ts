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
import { spansOf, tree } from '../test/spans.js';

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const LIBRARIES = ['express', 'graphql16', 'hono', 'koa', '@hono/node-server'];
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
  mkdirSync(join(app, 'node_modules/@hono'));
  for (const library of LIBRARIES) {
    symlinkSync(join(PACKAGE, 'node_modules', library), join(app, 'node_modules', library), 'dir');
  }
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
