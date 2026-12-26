/**
 * `probaraSnap` on a real Chromium page, in a real `playwright test`. CI installs no browser for
 * this package, so the suite runs only where Playwright's Chromium is installed
 * (`pnpm exec playwright install chromium`).
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createWorkspace,
  PLAYWRIGHT_DIR,
  probaraEnv,
  TOKEN,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const TIMEOUT = 180_000;

/** Whether the Chromium of the `@playwright/test` the project runs with is on this machine. */
function chromiumInstalled(): boolean {
  try {
    const require = createRequire(join(PLAYWRIGHT_DIR, 'package.json'));
    const { chromium } = require('@playwright/test') as {
      chromium: { executablePath(): string };
    };
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

describe.skipIf(!chromiumInstalled())('the options of probaraSnap on real Chromium pages', () => {
  let fake: FakeProbara;
  let workspace: Workspace;

  beforeAll(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    workspace = await createWorkspace();
  }, TIMEOUT);

  afterAll(async () => {
    await fake.close();
    await workspace.remove();
  });

  it(
    'capture what they say and leave the page as it was, and the viewports of one name are screenshots of one build',
    async () => {
      const run = await workspace.playwright(
        [
          'test',
          '--config',
          'playwright.snap-capture.config.js',
          '--reporter=line,@probara/playwright-reporter',
        ],
        probaraEnv(fake.baseUrl, { PROBARA_COMMIT: 'a'.repeat(40), PROBARA_BRANCH: 'feat/cart' }),
      );

      const output = run.stdout + run.stderr;
      expect(output).toContain('13 passed');
      expect(run.exitCode).toBe(0);
      const sizes = fake
        .snapBuilds()[0]
        ?.screenshots.filter(({ name }) => name === 'sizes')
        .map(({ viewport }) => viewport);
      expect(sizes).toEqual([
        { width: 500, height: 400 },
        { width: 844, height: 390 },
      ]);
      const aria = fake.snapBuilds()[0]?.screenshots.filter(({ kind }) => kind === 'aria');
      expect(aria?.map(({ name, parentName }) => [name, parentName])).toEqual([
        ['both', 'both'],
        ['tree', undefined],
        ['box', undefined],
      ]);
      expect(output).toContain('Probara Snap left out the text, which is empty: "strict"');
    },
    TIMEOUT,
  );
});

describe.skipIf(!chromiumInstalled())('probaraSnap on a real Chromium page', () => {
  let fake: FakeProbara;
  let workspace: Workspace;
  let run: CommandRun;

  beforeAll(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    workspace = await createWorkspace();
    run = await workspace.playwright(
      [
        'test',
        '--config',
        'playwright.snap-browser.config.js',
        '--reporter=line,@probara/playwright-reporter',
      ],
      probaraEnv(fake.baseUrl, { PROBARA_COMMIT: 'a'.repeat(40), PROBARA_BRANCH: 'feat/cart' }),
    );
  }, TIMEOUT);

  afterAll(async () => {
    await fake.close();
    await workspace.remove();
  });

  it('holds the page still while it captures, applies the masking and restores the page', () => {
    expect(run.stdout + run.stderr).toContain('1 passed');
    expect(run.exitCode).toBe(0);
  });

  it('sends PNGs, a JPEG and its ARIA snapshot with the browser, the viewport and the color scheme of the page', () => {
    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([
      {
        name: 'viewport',
        browser: 'chromium',
        viewport: { width: 800, height: 600 },
        colorMode: 'dark',
      },
      { name: 'full', diff: 'sensitive', viewport: { width: 800, height: 600 }, colorMode: 'dark' },
      { name: 'photo', viewport: { width: 800, height: 600 } },
      { name: 'photo', kind: 'aria', parentName: 'photo' },
      { name: 'window' },
    ]);
    const window = fake.snapBuilds()[0]?.screenshots.at(-1) as unknown as {
      description: string;
      viewport?: { width: number; height: number };
    };
    expect(`${window.viewport?.width}x${window.viewport?.height}`).toBe(window.description);
    const uploads = fake
      .requestsTo('snapUploadFile')
      .map(({ body }) => (body as { type: string }).type);
    expect(uploads.sort()).toEqual([
      expect.stringMatching(/yaml/) as string,
      'image/jpeg',
      'image/png',
      'image/png',
      'image/png',
    ]);
    expect(fake.snapFiles()).toHaveLength(5);
  });
});

describe.skipIf(!chromiumInstalled())('the screenshots Playwright takes by itself', () => {
  let workspace: Workspace;

  beforeAll(async () => {
    workspace = await createWorkspace();
  }, TIMEOUT);

  afterAll(async () => {
    await workspace.remove();
  });

  it(
    'are sent with snapScreenshots, also from a merged report, and only then',
    async () => {
      const sent = async (args: readonly string[], screenshots: boolean) => {
        const fake = await startFakeProbara({ token: TOKEN });
        const run = await workspace.playwright(
          [...args, '--reporter=@probara/playwright-reporter'],
          probaraEnv(fake.baseUrl, {
            PROBARA_COMMIT: 'a'.repeat(40),
            PROBARA_BRANCH: 'feat/cart',
            PROBARA_SNAP_SCREENSHOTS: String(screenshots),
          }),
        );
        await fake.close();
        expect(run.stdout + run.stderr).not.toContain('Probara reporting is off');
        return fake.snapBuilds()[0]?.screenshots;
      };
      const config = ['test', '--config', 'playwright.snap-automatic.config.js'];
      const chat = 'opens a chat beside the cart';
      const taken = [
        { name: 'shows the cart', browser: 'chromium', viewport: { width: 800, height: 600 } },
        { name: chat },
        { name: `${chat} #2` },
        { name: `${chat} #3` },
        { name: 'pays (failed)', kind: 'failure' },
      ];

      expect(await sent(config, false)).toMatchObject([
        { name: chat },
        { name: 'pays (failed)', kind: 'failure' },
      ]);
      expect(await sent(config, true)).toMatchObject(taken);
      await workspace.playwright([...config, '--reporter=blob'], {});
      expect(await sent(['merge-reports', 'blob-report'], true)).toMatchObject(
        taken.map(({ name }) => ({ name })),
      );
    },
    TIMEOUT,
  );
});
