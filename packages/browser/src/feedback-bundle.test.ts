/**
 * The feedback widget costs nothing to a page that never shows it: bundled with the real tsdown, an
 * app importing the SDK, `captureFeedback` included, gets the widget only as a separate chunk loaded
 * on demand, never in its entry.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsdown';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch: string[] = [];

afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('the feedback widget in an app bundle', () => {
  it('stays out of the entry chunk and is split into its own', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'probara-browser-feedback-'));
    scratch.push(cwd);
    const source = join(ROOT, 'src', 'index.ts').replaceAll('\\', '/');
    writeFileSync(
      join(cwd, 'entry.ts'),
      `import { init, captureFeedback } from '${source}';\ninit({ dsn: 'https://k@h/' });\ncaptureFeedback({ message: 'hi' });\n`,
    );
    const outDir = join(cwd, 'out');
    await build({
      config: false,
      cwd,
      entry: ['entry.ts'],
      format: 'esm',
      platform: 'browser',
      outDir,
      dts: false,
      logLevel: 'silent',
      external: [/^@probara\/vis-capture/],
      deps: { alwaysBundle: ['@probara/error-core'] },
    });
    const files = readdirSync(outDir).filter((name) => name.endsWith('.mjs'));
    const entry = readFileSync(join(outDir, 'entry.mjs'), 'utf8');
    const chunks = files
      .filter((name) => name !== 'entry.mjs')
      .map((name) => readFileSync(join(outDir, name), 'utf8'));
    expect(entry).toContain('"feedback"');
    expect(entry).not.toContain('data-probara-feedback');
    expect(entry).not.toContain('Send feedback');
    expect(chunks.some((chunk) => chunk.includes('data-probara-feedback'))).toBe(true);
  }, 60_000);
});
