/** The files the README and the page of the stories show, run as they are by a real Vitest. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imageSizeOf, screenshotsOf } from '../support/screenshots.js';
import {
  createWorkspace,
  installOf,
  probaraEnv,
  TOKEN,
  type CommandRun,
  type Workspace,
} from '../support/workspace.js';
import { examplesOf, page } from './pages.js';

const VITEST = join(installOf('vitest'), 'vitest.mjs');
const COMMAND = 'npx vitest run --project=storybook';
const OUTSIDE = 'defineConfig({ server: { fs: { strict: false } },';

describe('the examples of the docs', () => {
  let fake: FakeProbara;
  let workspace: Workspace;
  let run: CommandRun;

  beforeAll(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    workspace = await createWorkspace('docs');
    for (const { path, content } of [
      ...examplesOf('README.md'),
      ...examplesOf('docs/stories.md'),
    ]) {
      const file = join(workspace.dir, path);
      await mkdir(dirname(file), { recursive: true });
      // The packages of the workspace are links to files outside of it, which Vite serves to no browser by default.
      await writeFile(file, content.replace('defineConfig({', OUTSIDE));
    }
    expect(page('README.md')).toContain(COMMAND);
    run = await workspace.node([VITEST, ...COMMAND.split(' ').slice(2)], probaraEnv(fake));
  }, 300_000);

  afterAll(async () => {
    await fake.close();
    await workspace.remove();
  });

  it('send the screenshots the pages name', () => {
    expect(run.exitCode, run.output).toBe(0);
    expect(
      screenshotsOf(fake)
        .map(({ name }) => name)
        .sort(),
      run.output,
    ).toEqual([
      'button--primary',
      'button--themes [dark]',
      'button--themes [light]',
      'checkout--default [dark]',
      'checkout--default [light]',
      'checkout--default [phone]',
      'checkout--light-only [light]',
      'menu--opened',
      'menu--opened/button',
      'menu--opened/closed',
      'page--home',
      'scrolled--focused',
    ]);
  });

  it('capture what the pages say', () => {
    const taken = (name: string) => screenshotsOf(fake).find((each) => each.name === name);
    const [width = 0, height = 0] = imageSizeOf(fake, taken('menu--opened/button'));
    const [fittedWidth = 0, fittedHeight = 0] = imageSizeOf(fake, taken('menu--opened/closed'));
    // The button at the corner of the page, with 4 pixels where the page has room; the story is enlarged twice.
    expect(width).toBeGreaterThan(40);
    expect(height).toBeGreaterThan(20);
    expect(fittedWidth).toBeGreaterThan((width - 4) * 2);
    expect(fittedHeight).toBeGreaterThan((height - 4) * 2);
    expect(fittedWidth).toBeLessThan(200);
    expect(taken('menu--opened')?.sha256).toBe(taken('menu--opened/closed')?.sha256);
    expect(taken('checkout--default [phone]')?.viewport?.width).toBe(390);
    expect(taken('checkout--default [dark]')?.colorMode).toBe('dark');
    expect(taken('checkout--default [light]')?.colorMode).toBe('light');
    const { viewport } = taken('page--home') ?? {};
    expect(imageSizeOf(fake, taken('page--home'))).toEqual([viewport?.width, viewport?.height]);
  });
});
