/**
 * What each entry of `@probara/browser` weighs in a page, gzipped, bundled with the real tsdown. An
 * app that only reports errors carries nothing of tracing, logs, metrics nor replays. When a budget fails,
 * look for what the change drags in before raising it.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build, type InlineConfig } from 'tsdown';
import { afterAll, describe, expect, it } from 'vitest';

const SOURCES = dirname(fileURLToPath(import.meta.url));
const source = (path: string): string => join(SOURCES, path).replaceAll('\\', '/');
const scratch: string[] = [];

afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const ESM: InlineConfig = {
  format: 'esm',
  deps: { neverBundle: [/^@probara\/vis-capture/], alwaysBundle: ['@probara/error-core'] },
};
const IIFE: InlineConfig = {
  define: {
    'globalThis.__PROBARA_NO_DEBUG__': 'false',
    'globalThis.__PROBARA_NO_WORKER__': 'false',
  },
  format: 'iife',
  globalName: 'Probara',
  deps: {
    alwaysBundle: ['@probara/error-core', '@probara/vis-capture'],
    neverBundle: ['@probara/vis-capture/replay', /feedback-widget\.js$/],
  },
};

async function bundled(code: string, format: InlineConfig): Promise<string> {
  const cwd = mkdtempSync(join(tmpdir(), 'probara-browser-size-'));
  scratch.push(cwd);
  writeFileSync(join(cwd, 'entry.ts'), code);
  const outDir = join(cwd, 'out');
  await build({
    config: false,
    cwd,
    entry: ['entry.ts'],
    platform: 'browser',
    target: 'es2022',
    outDir,
    outputOptions: { entryFileNames: 'entry.js' },
    dts: false,
    minify: true,
    logLevel: 'silent',
    alias: {
      '@probara/vis-capture/replay': source('../../vis-capture/src/replay.ts'),
      '@probara/vis-capture': source('../../vis-capture/src/index.ts'),
      '@probara/error-core': source('../../error-core/src/index.ts'),
    },
    ...format,
  });
  return readFileSync(join(outDir, 'entry.js'), 'utf8');
}

const TELEMETRY = ['vnd.sentry.items', 'sentry.segment.id', 'sentry.message.template'];
const INIT = `init({ dsn: 'https://k@h/' });`;

describe('what an app leaves out at build time', () => {
  const REPLAYS = `import { init, replayIntegration } from '${source('index.ts')}';
init({ dsn: 'https://k@h/', replaysSessionSampleRate: 1, integrations: [replayIntegration()] });`;

  it.each([
    {
      flag: '__PROBARA_NO_DEBUG__',
      gone: ['The SDK is off', 'The replay stopped'],
      saves: 500,
    },
    {
      flag: '__PROBARA_NO_WORKER__',
      gone: ['CompressionStream("deflate")'],
      saves: 300,
    },
  ])(
    '$flag drops its code, which is there without it',
    async ({ flag, gone, saves }) => {
      const quoted = (bundle: string) => bundle.replace(/[`']/g, '"');
      const whole = quoted(await bundled(REPLAYS, ESM));
      const without = quoted(
        await bundled(REPLAYS, { ...ESM, define: { [`globalThis.${flag}`]: 'true' } }),
      );
      for (const text of gone) {
        expect([text, whole.includes(text), without.includes(text)]).toEqual([text, true, false]);
      }
      expect(without.includes(flag)).toBe(false);
      expect(whole.length - without.length).toBeGreaterThan(saves);
    },
    60_000,
  );
});

describe('the weight of each entry', () => {
  it.each([
    {
      entry: 'an app that only reports errors',
      code: `import { init, captureException } from '${source('index.ts')}';
${INIT} captureException(new Error('x'));`,
      format: ESM,
      budget: 20_500,
      telemetry: false,
    },
    {
      entry: 'an app that also traces',
      code: `import { init, startSpan } from '${source('index.ts')}';
${INIT} startSpan({ name: 'x' }, () => 1);`,
      format: ESM,
      budget: 26_500,
      telemetry: true,
    },
    {
      entry: 'an app that also traces its pages and web vitals',
      code: `import { init, startSpan, browserTracingIntegration } from '${source('index.ts')}';
init({ dsn: 'https://k@h/', integrations: [browserTracingIntegration()] });
startSpan({ name: 'x' }, () => 1);`,
      format: ESM,
      budget: 32_500,
      telemetry: true,
    },
    {
      entry: 'an app that also sends its console as logs',
      code: `import { init, consoleLoggingIntegration } from '${source('index.ts')}';
init({ dsn: 'https://k@h/', integrations: [consoleLoggingIntegration()] });`,
      format: ESM,
      budget: 23_000,
      telemetry: true,
    },
    {
      entry: 'an app that also profiles',
      code: `import { init, browserProfilingIntegration } from '${source('index.ts')}';
init({ dsn: 'https://k@h/', integrations: [browserProfilingIntegration()] });`,
      format: ESM,
      budget: 24_000,
      telemetry: true,
    },
    {
      entry: 'an app that also records replays',
      code: `import { init, replayIntegration } from '${source('index.ts')}';
init({ dsn: 'https://k@h/', replaysSessionSampleRate: 1, integrations: [replayIntegration()] });`,
      format: ESM,
      budget: 27_000,
      telemetry: false,
    },
    {
      entry: 'the whole npm entry',
      code: `export * from '${source('index.ts')}';`,
      format: ESM,
      budget: 45_500,
      telemetry: true,
    },
    {
      entry: 'probara.browser.min.js',
      code: `export * from '${source('script.ts')}';`,
      format: IIFE,
      budget: 46_000,
      telemetry: false,
    },
    {
      entry: 'probara.browser.telemetry.min.js',
      code: `export * from '${source('script-telemetry.ts')}';`,
      format: IIFE,
      budget: 61_500,
      telemetry: true,
    },
    {
      entry: 'probara.feedback.min.js',
      code: `export * from '${source('feedback-widget.ts')}';`,
      format: { ...IIFE, globalName: 'ProbaraFeedback' },
      budget: 6000,
      telemetry: false,
    },
  ])(
    '$entry stays under $budget bytes',
    async ({ entry, code, format, budget, telemetry }) => {
      const bundle = await bundled(code, format);
      const size = gzipSync(bundle).length;
      expect(size, `${entry} weighs ${String(size)} bytes gzipped`).toBeLessThanOrEqual(budget);
      expect(TELEMETRY.some((marker) => bundle.includes(marker))).toBe(telemetry);
    },
    60_000,
  );
});
