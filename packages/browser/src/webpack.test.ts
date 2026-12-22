/**
 * An app built with webpack in production mode, minified as webpack does by default, reports its
 * errors: the minifier of webpack 5.114 loses names other minifiers keep.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'tsdown';
import ts from 'typescript';
import { afterAll, beforeAll, expect, it } from 'vitest';
import webpack from 'webpack';

const sources = dirname(fileURLToPath(import.meta.url));
const source = (path: string): string => join(sources, path).replaceAll('\\', '/');
const dir = mkdtempSync(join(tmpdir(), 'probara-browser-webpack-'));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const PAGE = 'https://app.test/';
const APP = `import { captureException, init } from './sdk.js';
init({ dsn: 'https://key@app.test/' });
captureException(new Error('The payment failed'));`;

/** The SDK as it is published: one module, not minified. */
beforeAll(async () => {
  await build({
    config: false,
    cwd: dir,
    entry: { sdk: source('index.ts') },
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    outDir: dir,
    clean: false,
    outputOptions: { entryFileNames: '[name].js' },
    dts: false,
    logLevel: 'silent',
    alias: {
      '@probara/vis-capture/replay': source('../../vis-capture/src/replay.ts'),
      '@probara/vis-capture': source('../../vis-capture/src/index.ts'),
      '@probara/error-core': source('../../error-core/src/index.ts'),
    },
  });
}, 60_000);

async function buildApp(name: string, code: string): Promise<string> {
  writeFileSync(join(dir, `${name}.js`), code);
  const compiler = webpack({
    mode: 'production',
    context: dir,
    entry: `./${name}.js`,
    output: { path: join(dir, 'out'), publicPath: '', filename: `${name}.js` },
    performance: { hints: false },
  });
  await new Promise<void>((resolve, reject) => {
    compiler.run((error, stats) => {
      if (error ?? stats?.hasErrors()) reject(error ?? new Error(stats?.toString()));
      else resolve();
    });
  });
  return join(dir, 'out', `${name}.js`);
}

/** What a script reads that neither it nor the browser declares. */
function unknownNames(script: string): string[] {
  const program = ts.createProgram([script], {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    types: [],
    target: ts.ScriptTarget.ES2022,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
  });
  return program
    .getSemanticDiagnostics()
    .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, ' '))
    .filter((message) => message.startsWith('Cannot find name'));
}

it('keeps every name the SDK uses', async () => {
  const code = `import * as sdk from './sdk.js'; globalThis.sdk = sdk;`;
  expect(unknownNames(await buildApp('whole', code))).toEqual([]);
}, 60_000);

it('sends the error of an app that webpack minified', async () => {
  const app = await buildApp('app', APP);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const envelopes: string[] = [];
    await page.route('**/*', async (route) => {
      const request = route.request();
      if (request.method() === 'POST') envelopes.push(request.postData() ?? '');
      await route.fulfill({ contentType: 'text/html', body: '<p>Checkout</p>' });
    });
    await page.goto(PAGE);
    await page.addScriptTag({ path: app });
    await expect
      .poll(() => envelopes.join('\n'), { timeout: 10_000 })
      .toContain('The payment failed');
  } finally {
    await browser.close();
  }
}, 120_000);
