/**
 * `cy.probaraSnap` in a real `cypress run`: Cypress takes the screenshots of a page, and the plugin uploads them as
 * one Probara Snap build at the end of the run, to a fake Probara that verifies every PNG.
 *
 * The specs of this file live in the fixture project of `test/support/project.ts`; the run is the user's: the built
 * reporter by its package name, the built core, and a fake Probara.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReportRequest } from '@probara/core';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SNAP_OFF_FILE } from '../src/browser-message.js';
import { VERSION } from '../src/version.js';
import { CYPRESS_DIR, ensureCypressBinaryOnce } from './support/cypress-binary.js';
import {
  createWorkspace,
  outputOf,
  probaraEnv,
  TOKEN,
  writeProject,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const SPEC = 'cypress/e2e/snap.cy.js';
const CYPRESS_VERSION = (
  JSON.parse(readFileSync(join(CYPRESS_DIR, 'package.json'), 'utf8')) as { version: string }
).version;
const TIMEOUT = 300_000;
const COMMIT = 'a'.repeat(40);

beforeAll(() => ensureCypressBinaryOnce());

interface Screenshot {
  name: string;
  sha256: string;
  browser?: string;
  viewport?: { width: number; height: number };
  colorMode?: string;
  diff?: unknown;
  kind?: string;
  /** None for a screenshot of `cy.screenshot`. */
  test?: {
    automationKey: string;
    caseDisplayIds?: string[];
    file: string;
    retry: number;
    retries?: number;
  };
}

function screenshotsOf(fake: FakeProbara): Screenshot[] {
  return (fake.snapBuilds()[0]?.screenshots ?? []) as unknown as Screenshot[];
}

function resultsOf(fake: FakeProbara): ReportRequest['results'] {
  return fake.reports().flatMap((report) => report.results);
}

function keyOf(title: string): string {
  return `${SPEC} > Snap ${title}`;
}

describe('cy.probaraSnap in a run without the plugin that asks to fail', () => {
  const ALONE = 'cypress/e2e/alone.cy.js';
  let workspace: Workspace;

  beforeAll(async () => {
    workspace = await createWorkspace('no-plugin', { broken: false, snap: true });
    await writeProject(workspace.dir, {
      [ALONE]: `it('takes the cart', () => {
  cy.visit('app/cart.html');
  cy.probaraSnap('cart');
  cy.probaraSnap('cart-again');
});
`,
      'cypress.config.js': `module.exports = {
  e2e: {
    reporter: '@probara/cypress-reporter',
    reporterOptions: { projectId: 'SHOP', snapFailOnUploadFailure: true },
    screenshotOnRunFailure: false,
  },
};
`,
    });
  }, TIMEOUT);

  afterAll(async () => {
    await workspace.remove();
  });

  it.each([
    ['PROBARA_ENABLED is false', { PROBARA_ENABLED: 'false' }, 0],
    ['PROBARA_SNAP is off', { PROBARA_SNAP: 'off' }, 0],
    ['no variable turns it off', {}, 1],
  ])(
    'when %s',
    async (_, env, exitCode) => {
      const fake = await startFakeProbara({ token: TOKEN });
      const run = await workspace.cypress(
        ['--browser', 'electron', '--spec', ALONE],
        probaraEnv(fake.baseUrl, env),
      );
      await fake.close();

      expect(run.exitCode, outputOf(run)).toBe(exitCode);
      expect(
        JSON.stringify(fake.requests).includes(
          'the Cypress config registers no plugin of @probara/cypress-reporter',
        ),
      ).toBe(exitCode === 1);
      expect(existsSync(join(workspace.dir, SNAP_OFF_FILE))).toBe(false);
    },
    TIMEOUT,
  );
});

describe('a real cypress run whose specs call cy.probaraSnap', () => {
  let fake: FakeProbara;
  let workspace: Workspace;
  let run: CommandRun;

  beforeAll(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    workspace = await createWorkspace('project', { broken: false, snap: true });
    run = await workspace.cypress(
      ['--browser', 'electron', '--spec', SPEC],
      probaraEnv(fake.baseUrl, {
        PROBARA_COMMIT: COMMIT,
        PROBARA_BRANCH: 'feat/cart',
        PROBARA_SNAP_SCREENSHOTS: 'true',
      }),
    );
  }, TIMEOUT);

  afterAll(async () => {
    await fake.close();
    await workspace.remove();
  });

  it('keeps the exit code of the tests and logs the build page, without the token', () => {
    // Two tests fail on purpose: the name used twice, and the one that fails after its screenshot.
    expect(run.exitCode, outputOf(run)).toBe(2);
    expect(run.stdout).toContain(
      `[probara] Sent 18 screenshots to the Snap build #1 (${String(fake.snapFiles().length)} new files): ${fake.baseUrl}/projects/SHOP/snap/${fake.snapBuilds()[0]?.ulid ?? ''}`,
    );
    expect(outputOf(run)).not.toContain(TOKEN);
  });

  it('sends the PNGs Cypress took as one build of the run, with the browser, the viewport and the color scheme', () => {
    expect(fake.snapBuilds()).toMatchObject([
      { commit: COMMIT, branch: 'feat/cart', jobStatus: 'progress', runUlid: fake.runs()[0]?.ulid },
    ]);
    const screenshots = screenshotsOf(fake);
    const ofTests = screenshots.filter(
      ({ kind, test }) => kind !== 'failure' && test !== undefined,
    );
    expect(
      ofTests.map(({ name, test }) => `${test?.automationKey ?? ''} | ${name}`).sort(),
    ).toEqual(
      [
        `${keyOf('captures what its options say')} | clip`,
        `${keyOf('captures what its options say')} | heading`,
        `${keyOf('captures what its options say')} | phone-whole`,
        `${keyOf('captures what its options say')} | sizes`,
        `${keyOf('captures what its options say')} | sizes`,
        `${keyOf('captures what a box lets see of an element, scrolled into view')} | row`,
        `${keyOf('fails after its screenshot')} | before-the-failure`,
        `${keyOf('takes its screenshots again on its retry')} | first-only`,
        `${keyOf('takes its screenshots again on its retry')} | retried`,
        `${keyOf('takes its screenshots again on its retry')} | second-only`,
        `${keyOf('takes the cart')} | cart`,
        `${keyOf('takes the cart')} | cart-whole`,
        `${keyOf('takes the same name in another test')} | cart`,
        `${keyOf('uses a name twice')} | twice`,
      ].sort(),
    );
    for (const screenshot of ofTests) {
      expect(screenshot).toMatchObject({
        browser: 'electron',
        browserVersion: expect.stringMatching(/^\d+\./) as string,
        ...(/^(sizes|phone)/.test(screenshot.name)
          ? {}
          : { viewport: { width: 800, height: 600 } }),
        sdk: { name: '@probara/cypress-reporter', version: VERSION },
        automationLibrary: { name: 'cypress', version: CYPRESS_VERSION },
      });
      // Electron follows the color scheme of the machine the test runs on.
      expect(['light', 'dark']).toContain(screenshot.colorMode);
    }
    expect(
      ofTests
        .map(({ name, test }) => `${name}: ${String(test?.retries)}`)
        .filter((entry) => entry.startsWith('retried') || entry.startsWith('cart-whole')),
    ).toEqual(['cart-whole: 0', 'retried: 1']);
    // The fake stores a file only when its bytes are a PNG that hashes to its name; equal pages are one file.
    expect(fake.snapFiles()).toHaveLength(new Set(screenshots.map(({ sha256 }) => sha256)).size);
  });

  it('gives each screenshot the automation key and the cases of its test, as the results have them', () => {
    const keys = new Set(resultsOf(fake).map((result) => result.automationKey));
    for (const { test } of screenshotsOf(fake)) {
      if (test === undefined) continue;
      expect(keys.has(test.automationKey)).toBe(true);
      expect(test.file).toBe(SPEC);
    }
    const cart = screenshotsOf(fake).find(
      ({ name, test }) => name === 'cart' && test?.automationKey === keyOf('takes the cart'),
    );
    expect(cart?.test).toMatchObject({ caseDisplayIds: ['SHOP-7'], retry: 0 });
  });

  it('masks and hides what the options name, takes the whole page on demand, and leaves the page as it was', () => {
    // The test itself asserts that the page holds no style of the capture afterwards.
    const [taken] = resultsOf(fake).filter(
      (result) => result.automationKey === keyOf('takes the cart'),
    );
    expect(taken?.status).toBe('passed');
    const whole = screenshotsOf(fake).find(({ name }) => name === 'cart-whole');
    const viewport = screenshotsOf(fake).find(
      ({ name, test }) => name === 'cart' && test?.automationKey === keyOf('takes the cart'),
    );
    expect(whole?.diff).toBe('sensitive');
    expect(whole?.sha256).not.toBe(viewport?.sha256);
    // The same name in another test, of a page without its banner: a screenshot of its own.
    const other = screenshotsOf(fake).find(
      ({ test }) => test?.automationKey === keyOf('takes the same name in another test'),
    );
    expect(other?.sha256).not.toBe(viewport?.sha256);
  });

  it('captures an element with its padding, what a box lets see of one, a part of the page, and each viewport, whole on demand', () => {
    const sizes = new Map(
      fake
        .requestsTo('snapUploadFile')
        .map(({ body }) => body as { sha256: string; width?: number; height?: number })
        .map(({ sha256, width, height }) => [sha256, [width, height]]),
    );
    const takenIn = (title: string) =>
      screenshotsOf(fake)
        .filter(({ test }) => test?.automationKey === keyOf(title))
        .map(({ name, viewport, sha256 }) => [name, viewport?.width, sizes.get(sha256)]);

    expect(takenIn('captures what a box lets see of an element, scrolled into view')).toEqual([
      ['row', 800, [50, 20]],
    ]);
    expect(takenIn('captures what its options say')).toEqual([
      ['heading', 800, [800, expect.any(Number)]],
      ['clip', 800, [50, 30]],
      ['sizes', 300, [300, 400]],
      ['sizes', 393, [393, 852]],
      ['phone-whole', 393, [393, 1621]],
    ]);
  });

  it('sends a screenshot of cy.screenshot with snapScreenshots, named after its spec, and each failure with its test and retry', () => {
    const all = screenshotsOf(fake);
    const plain = all.filter(({ test }) => test === undefined);
    expect(plain.map(({ name }) => name)).toEqual([`${SPEC} plain`]);
    const failures = all.filter(({ kind }) => kind === 'failure');
    expect(failures.map(({ test }) => [test?.automationKey, test?.retry]).sort()).toEqual([
      [keyOf('fails after its screenshot'), 0],
      [keyOf('takes its screenshots again on its retry'), 0],
      [keyOf('uses a name twice'), 0],
    ]);
  });

  it('sends of a retried test each screenshot of the last attempt that took it', () => {
    const retried = screenshotsOf(fake).filter(
      ({ kind, test }) =>
        kind !== 'failure' &&
        test?.automationKey === keyOf('takes its screenshots again on its retry'),
    );
    expect(retried.map(({ name, test }) => [name, test?.retry])).toEqual([
      ['first-only', 0],
      ['retried', 1],
      ['second-only', 1],
    ]);
  });

  it('fails the test that uses a name twice, with the rule in its error', () => {
    const [twice] = resultsOf(fake).filter(
      (result) => result.automationKey === keyOf('uses a name twice'),
    );
    expect(twice?.status).toBe('failed');
    expect(twice?.notes).toContain(
      'probaraSnap(): the name "twice" is already used in this test: screenshot names must be unique within a test',
    );
  });

  it('keeps the screenshots out of the result attachments, and the failure screenshots in them', () => {
    const staged = fake.stagedFiles();
    const captured = screenshotsOf(fake).filter(({ kind }) => kind !== 'failure');
    const snapped = new Set(captured.map(({ sha256 }) => sha256));
    expect(staged.filter((file) => snapped.has(file.sha256))).toEqual([]);
    expect(staged.filter((file) => file.type.includes('probara.snap'))).toEqual([]);
    // One per failed attempt: the name used twice, the first attempt of the retried test, and the failure.
    expect(staged.filter((file) => file.type === 'image/png')).toHaveLength(3);
  });
});
