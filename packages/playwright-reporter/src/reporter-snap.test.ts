/** Probara Snap in the reporter: the screenshots of `probaraSnap` go out as one shard at the end. */
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FullConfig } from '@playwright/test/reporter';
import type { Logger } from '@probara/core';
import {
  githubOidcEnv,
  startFakeProbara,
  type FakeProbara,
} from '@probara/test-support/fake-probara';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeConfig, fakeResult, fakeTest, ROOT_DIR } from '../test/support/playwright-fakes.js';
import { png, snapped } from '../test/support/snap-fakes.js';
import ProbaraPlaywrightReporter, { type ProbaraPlaywrightOptions } from './index.js';
import { VERSION } from './version.js';

const TOKEN = 'prb_test_T0KEN_must_never_leak_42';
const COMMIT = 'a'.repeat(40);

describe('ProbaraPlaywrightReporter with Snap screenshots', () => {
  let fake: FakeProbara;
  let lines: string[];
  let logger: Logger;

  beforeEach(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    lines = [];
    logger = {
      debug: () => undefined,
      info: (message) => lines.push(`info: ${message}`),
      warn: (message) => {
        if (!message.includes('may get no baseline')) lines.push(`warn: ${message}`);
      },
      error: (message) => lines.push(`error: ${message}`),
    };
  });

  afterEach(async () => {
    await fake.close();
  });

  function reporterOf(
    env: Record<string, string> = {},
    config: Partial<FullConfig> = {},
    options: ProbaraPlaywrightOptions = {},
  ) {
    const reporter = new ProbaraPlaywrightReporter({
      ...options,
      env: {
        PROBARA_API_TOKEN: TOKEN,
        PROBARA_PROJECT: 'PRB',
        PROBARA_BASE_URL: fake.baseUrl,
        PROBARA_COMMIT: COMMIT,
        PROBARA_BRANCH: 'feat/cart',
        ...env,
      },
      logger,
    });
    reporter.onBegin(fakeConfig(config));
    return reporter;
  }

  it('uploads every screenshot at the end of the run as one build, linked to its test and to the run', async () => {
    const reporter = reporterOf();
    reporter.onTestEnd(
      fakeTest({ file: 'home.spec.ts', titles: ['home', 'PRB-7 renders'] }),
      fakeResult({ attachments: await snapped(['home', 1], ['home-menu', 2]) }),
    );
    reporter.onTestEnd(
      fakeTest({ file: 'cart.spec.ts', titles: ['cart', 'renders'], project: '' }),
      fakeResult({ attachments: await snapped(['cart', 3]) }),
    );
    expect(fake.requestsTo('snapCreateBuild')).toEqual([]);

    await reporter.onEnd();

    const [run] = fake.runs();
    const [build] = fake.snapBuilds();
    expect(fake.snapBuilds()).toHaveLength(1);
    expect(build).toMatchObject({
      projectId: 'PRB',
      commit: COMMIT,
      branch: 'feat/cart',
      runUlid: run?.ulid,
      jobStatus: 'progress',
      shardTotal: null,
    });
    expect(build?.screenshots).toEqual([
      {
        name: 'home',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        browser: 'chromium',
        viewport: { width: 1280, height: 720 },
        document: { width: 1280, height: 2000 },
        mediaType: 'screen',
        colorMode: 'light',
        sdk: { name: '@probara/playwright-reporter', version: VERSION },
        test: {
          automationKey: 'home.spec.ts > home > renders',
          project: 'chromium',
          caseDisplayIds: ['PRB-7'],
          titlePath: ['home', 'renders'],
          file: 'home.spec.ts',
          line: 3,
          column: 7,
          retry: 0,
          retries: 0,
          captureIndex: 0,
        },
      },
      expect.objectContaining({
        name: 'home-menu',
        test: expect.objectContaining({ captureIndex: 1 }) as unknown,
      }),
      {
        name: 'cart',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        browser: 'chromium',
        viewport: { width: 1280, height: 720 },
        document: { width: 1280, height: 2000 },
        mediaType: 'screen',
        colorMode: 'light',
        sdk: { name: '@probara/playwright-reporter', version: VERSION },
        test: {
          automationKey: 'cart.spec.ts > cart > renders',
          titlePath: ['cart', 'renders'],
          file: 'cart.spec.ts',
          line: 3,
          column: 7,
          retry: 0,
          retries: 0,
          captureIndex: 0,
        },
      },
    ]);
    expect(fake.snapFiles()).toHaveLength(3);
    expect(lines).toContain(
      `info: Sent 3 screenshots to the Snap build #1 (3 new files): ${fake.baseUrl}/projects/PRB/snap/${fake.snapBuilds()[0]?.ulid ?? ''}`,
    );
  });

  it('sends each screenshot with the reporter, Playwright, the browser version, the page and where its test is declared', async () => {
    const reporter = reporterOf({}, { version: '1.50.1' });
    const attachments = await snapped([
      'cart',
      { url: 'http://localhost:3000/cart', browser: { name: 'firefox', version: '132.0' } },
    ]);
    reporter.onTestEnd(
      fakeTest({
        file: 'cart.spec.ts',
        titles: ['cart', 'renders'],
        tags: ['@smoke', '@cart'],
        retries: 2,
      }),
      fakeResult({
        retry: 1,
        attachments,
        annotations: [
          { type: 'probara_case', description: 'PRB-3' },
          {
            type: 'issue',
            description: 'https://tracker.test/9',
            location: { file: `${ROOT_DIR}/cart.spec.ts`, line: 2, column: 5 },
          },
          { type: 'slow' },
        ],
      }),
    );

    await reporter.onEnd();

    expect(fake.snapBuilds()[0]?.screenshots).toEqual([
      {
        name: 'cart',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        browser: 'firefox',
        browserVersion: '132.0',
        url: 'http://localhost:3000/cart',
        viewport: { width: 1280, height: 720 },
        document: { width: 1280, height: 2000 },
        mediaType: 'screen',
        colorMode: 'light',
        sdk: { name: '@probara/playwright-reporter', version: VERSION },
        automationLibrary: { name: '@playwright/test', version: '1.50.1' },
        test: {
          automationKey: 'cart.spec.ts > cart > renders',
          project: 'chromium',
          caseDisplayIds: ['PRB-3'],
          titlePath: ['cart', 'renders'],
          file: 'cart.spec.ts',
          line: 3,
          column: 7,
          retry: 1,
          retries: 2,
          captureIndex: 0,
          annotations: [
            {
              type: 'issue',
              description: 'https://tracker.test/9',
              file: 'cart.spec.ts',
              line: 2,
            },
            { type: 'slow' },
          ],
          tags: ['@smoke', '@cart'],
        },
      },
    ]);
  });

  it('keeps Snap screenshots out of the result attachments, and failure screenshots out of Snap', async () => {
    const reporter = reporterOf();
    const failure = { name: 'screenshot', contentType: 'image/png', body: png(9) };
    reporter.onTestEnd(
      fakeTest(),
      fakeResult({
        status: 'failed',
        attachments: [...(await snapped(['home', 1])), failure],
      }),
    );

    await reporter.onEnd();

    expect(fake.stagedFiles().map(({ name, type }) => [name, type])).toEqual([
      ['screenshot.png', 'image/png'],
    ]);
    expect(fake.snapBuilds()[0]?.screenshots.map(({ name }) => name)).toEqual(['home']);
    expect(fake.requestsTo('snapUploadFile')).toHaveLength(1);
  });

  it('sends the shard of a sharded run: its index from 0 and the total', async () => {
    const reporter = reporterOf(
      { PROBARA_SNAP_NONCE: 'nightly-7' },
      { shard: { current: 2, total: 3 } },
    );
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));

    await reporter.onEnd();

    expect(fake.requestsTo('snapCreateBuild')[0]?.body).toMatchObject({
      ciNonce: 'nightly-7',
      shard: { index: 1, total: 3 },
    });
    expect(fake.snapBuilds()[0]).toMatchObject({ jobStatus: 'pending', shardTotal: 3 });
  });

  it('finalizes the shard of a sharded run that took no screenshot, with the snap option on', async () => {
    const reporter = reporterOf(
      { PROBARA_SNAP_NONCE: 'nightly-7', PROBARA_SNAP: 'true' },
      { shard: { current: 2, total: 2 } },
    );
    reporter.onTestEnd(fakeTest(), fakeResult());

    await reporter.onEnd();

    expect(fake.requestsTo('snapCreateBuild').map(({ body }) => body)).toMatchObject([
      { ciNonce: 'nightly-7', shard: { index: 1, total: 2 }, files: [] },
    ]);
    expect(fake.requestsTo('snapFinalizeShard').map(({ body }) => body)).toEqual([
      { screenshots: [] },
    ]);
    expect(lines.filter((line) => line.includes('Snap'))).toEqual([]);
  });

  it('sends no Snap request and logs nothing for a sharded run without screenshots and without the snap option', async () => {
    const reporter = reporterOf({}, { shard: { current: 2, total: 2 } });
    reporter.onTestEnd(fakeTest(), fakeResult());

    await reporter.onEnd();

    expect(fake.requests.filter(({ route }) => route.startsWith('snap'))).toEqual([]);
    expect(lines.filter((line) => /snap/i.test(line))).toEqual([]);
  });

  it('uploads the screenshots of a shard without the snap option, and warns once that the build needs it', async () => {
    const reporter = reporterOf(
      { PROBARA_SNAP_NONCE: 'nightly-7' },
      { shard: { current: 1, total: 2 } },
    );
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));

    await reporter.onEnd();

    expect(fake.snapBuilds()[0]?.screenshots.map(({ name }) => name)).toEqual(['home']);
    expect(lines.filter((line) => line.startsWith('warn: '))).toEqual([
      'warn: This sharded run sends Probara Snap screenshots without the snap option: set snap: true (PROBARA_SNAP=true) in every shard, or the build will not complete when a shard takes no screenshot',
    ]);
  });

  it('does not warn about the snap option when it is on, by option or by variable', async () => {
    const byOption = reporterOf(
      { PROBARA_SNAP_NONCE: 'nightly-7' },
      { shard: { current: 1, total: 2 } },
      { snap: true },
    );
    byOption.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await byOption.onEnd();
    const byVariable = reporterOf(
      { PROBARA_SNAP_NONCE: 'nightly-8', PROBARA_SNAP: 'true' },
      { shard: { current: 1, total: 2 } },
    );
    byVariable.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await byVariable.onEnd();

    expect(fake.snapBuilds()).toHaveLength(2);
    expect(lines.filter((line) => line.startsWith('warn: '))).toEqual([]);
  });

  it('asks for a nonce only in a sharded run that takes part in Snap', async () => {
    const out = reporterOf({}, { shard: { current: 1, total: 2 } });
    out.onTestEnd(fakeTest(), fakeResult());
    await out.onEnd();
    expect(lines.filter((line) => line.includes('nonce'))).toEqual([]);

    const taking = reporterOf({ PROBARA_SNAP: 'true' }, { shard: { current: 1, total: 2 } });
    taking.onTestEnd(fakeTest(), fakeResult());
    await taking.onEnd();

    expect(lines.filter((line) => line.includes('nonce'))).toEqual([
      'error: Could not send the Snap screenshots: a sharded run needs a nonce its shards share, and this CI gives none: set one (PROBARA_SNAP_NONCE in a reporter) to the same value in every shard',
    ]);
    expect(fake.requests.filter(({ route }) => route.startsWith('snap'))).toEqual([]);
  });

  it('sends the same name taken by two tests as two screenshots of one build', async () => {
    const reporter = reporterOf();
    reporter.onTestEnd(
      fakeTest({ file: 'home.spec.ts', titles: ['home', 'renders'] }),
      fakeResult({ attachments: await snapped(['page', 1]) }),
    );
    reporter.onTestEnd(
      fakeTest({ file: 'cart.spec.ts', titles: ['cart', 'renders'] }),
      fakeResult({ attachments: await snapped(['page', 2]) }),
    );

    await reporter.onEnd();

    expect(fake.snapBuilds()[0]?.screenshots.map(({ name }) => name)).toEqual(['page', 'page']);
    expect(lines.filter((line) => line.startsWith('error: '))).toEqual([]);
  });

  it('sends a run without shards and without a nonce as a whole build, complete at once', async () => {
    const reporter = reporterOf({ GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' });
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));

    await reporter.onEnd();

    expect(fake.requestsTo('snapCreateBuild')[0]?.body).not.toHaveProperty('ciNonce');
    expect(fake.snapBuilds()[0]).toMatchObject({ jobStatus: 'progress' });
  });

  it('joins the build of a nonce that was set without a shard, without screenshots too when snap is on', async () => {
    const first = reporterOf({ PROBARA_SNAP_NONCE: 'nightly-7' });
    first.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await first.onEnd();
    const second = reporterOf({ PROBARA_SNAP_NONCE: 'nightly-7', PROBARA_SNAP: 'true' });
    second.onTestEnd(fakeTest(), fakeResult());
    await second.onEnd();

    expect(fake.snapBuilds()).toMatchObject([
      { ciNonce: 'nightly-7', shardTotal: null, jobStatus: 'pending' },
    ]);
    expect(fake.snapBuilds()[0]?.shards).toHaveLength(2);
  });

  it('sends what the build is and how the tests of the shard went', async () => {
    const reporter = reporterOf(
      { PROBARA_SNAP_MODE: 'monitoring', PROBARA_SNAP_REFERENCE_BRANCH: 'release' },
      {},
      { snapSubset: true, snapReferenceBranch: 'develop' },
    );
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await reporter.onEnd({
      status: 'failed',
      startTime: new Date(1_790_000_000_000),
      duration: 1500.4,
    });

    expect(fake.snapBuilds()).toMatchObject([
      {
        options: { mode: 'monitoring', subset: true, referenceBranch: 'develop' },
        shards: [
          {
            testReport: { status: 'failed', startedAt: 1_790_000_000_000, durationMs: 1500 },
          },
        ],
      },
    ]);
  });

  it('sends a skipped build once for all the shards, and none of the screenshots', async () => {
    for (const current of [1, 2]) {
      const reporter = reporterOf(
        { PROBARA_SNAP_NONCE: 'n-1' },
        { shard: { current, total: 2 } },
        { snapSkipped: true },
      );
      if (current === 1) {
        reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
      }
      await reporter.onEnd();
    }

    expect(fake.snapBuilds()).toMatchObject([
      { options: { skipped: true }, jobStatus: 'complete', screenshots: [] },
    ]);
    expect(lines.filter((line) => line.startsWith('warn: '))).toEqual([]);
  });

  describe('of a command that runs a part of the tests', () => {
    const { argv } = process;
    afterEach(() => {
      process.argv = argv;
    });

    it('sends a subset, also without screenshots, unless snapSubset says otherwise', async () => {
      process.argv = ['node', 'playwright', 'test', '--last-failed'];
      await reporterOf({}, {}, { snap: true }).onEnd();
      const whole = reporterOf({}, {}, { snap: true, snapSubset: false });
      whole.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
      await whole.onEnd();

      expect(fake.snapBuilds().map(({ options }) => options.subset)).toEqual([true, false]);
      expect(lines.filter((line) => line.includes('--last-failed'))).toHaveLength(1);
    });

    it('warns of every build it does not send because no visual test of it ran and the snap option is off', async () => {
      process.argv = ['node', 'playwright', 'test', '--only-changed=origin/main'];
      const warnings = () => lines.filter((line) => line.startsWith('warn: '));
      await reporterOf().onEnd();
      expect(warnings()).toEqual([]);

      await reporterOf({}, {}, { snapDefaults: { fullPage: true } }).onEnd();
      expect(warnings()).toEqual([
        expect.stringMatching(/--only-changed.*no Snap build.*set snap: true/),
      ]);

      const names = { values: ['desktop', 'mobile'], get: () => 'desktop' };
      const reporter = reporterOf({}, {}, { snapBuildName: names });
      reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
      await reporter.onEnd();
      expect(fake.snapBuilds()).toMatchObject([{ name: 'desktop', options: { subset: true } }]);
      expect(warnings()).toHaveLength(2);
      expect(warnings()[1]).toMatch(/no Snap build "mobile"/);
    });

    it('says what to set for a filter by title, and sends a whole build', async () => {
      process.argv = ['node', 'playwright', 'test', '--grep', '@visual'];
      const reporter = reporterOf({}, {}, { snap: true });
      reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
      await reporter.onEnd();

      expect(fake.snapBuilds()).toMatchObject([{ options: { subset: false } }]);
      expect(lines).toContainEqual(expect.stringContaining('set snapSubset: true'));
    });
  });

  it('sends the base branch, the pull request and the run source of the options over their variables', async () => {
    const reporter = reporterOf(
      { PROBARA_SNAP_BASE_BRANCH: 'develop', PROBARA_SNAP_PULL_REQUEST: '40' },
      {},
      { snapBaseBranch: 'release', source: { branch: 'fix/cart' } },
    );
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await reporter.onEnd();

    expect(fake.requestsTo('snapCreateBuild')[0]?.body).toMatchObject({
      branch: 'fix/cart',
      baseBranch: 'release',
      pullRequestNumber: 40,
    });
  });

  it('names the build and its nonce from snapBuildName and snapNonce, or their variables', async () => {
    const byVariable = reporterOf({
      PROBARA_SNAP_BUILD_NAME: 'mobile',
      PROBARA_SNAP_NONCE: 'nightly-7',
    });
    byVariable.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await byVariable.onEnd();
    const byOption = reporterOf(
      { PROBARA_SNAP_BUILD_NAME: 'mobile', PROBARA_SNAP_NONCE: 'nightly-7' },
      {},
      { snapBuildName: 'desktop', snapNonce: 'nightly-8' },
    );
    byOption.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await byOption.onEnd();

    expect(
      fake.requestsTo('snapCreateBuild').map((request) => {
        const { name, ciNonce } = request.body as { name: string; ciNonce: string };
        return { name, ciNonce };
      }),
    ).toEqual([
      { name: 'mobile', ciNonce: 'nightly-7' },
      { name: 'desktop', ciNonce: 'nightly-8' },
    ]);
  });

  it('turns reporting off on a snapNonce that is not a string, naming it', async () => {
    const reporter = reporterOf({}, {}, { snapNonce: 7 as unknown as string });
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await reporter.onEnd();

    expect(lines).toEqual(['error: Probara reporting is off: snapNonce must be a string']);
    expect(fake.requests).toEqual([]);
  });

  describe('of a config with projects', () => {
    const projectsOf = async (names: readonly string[]) => {
      const reporter = reporterOf(
        {},
        { projects: names.map((name) => ({ name, use: {} })) as never },
      );
      for (const [index, project] of names.entries()) {
        reporter.onTestEnd(
          fakeTest({ project, id: `t-${index}` }),
          fakeResult({
            status: 'failed',
            attachments: [
              ...(await snapped(['home', index + 1])),
              { name: 'screenshot', contentType: 'image/png', path: failedShot },
            ],
          }),
        );
      }
      await reporter.onEnd();
      return (fake.snapBuilds().at(-1)?.screenshots ?? []).map(({ name, test }) => [
        name,
        (test as { project?: string }).project,
      ]);
    };
    const folder = mkdtempSync(join(tmpdir(), 'probara-playwright-projects-'));
    const failedShot = join(folder, 'test-failed-1.png');
    writeFileSync(failedShot, png(9));
    afterAll(() => {
      rmSync(folder, { recursive: true, force: true });
    });

    it('sends the same test in two projects as two screenshots, each with its project', async () => {
      expect(await projectsOf(['spanish', 'english'])).toEqual([
        ['home', 'spanish'],
        ['home', 'english'],
        ['login > logs in (failed)', 'spanish'],
        ['login > logs in (failed)', 'english'],
      ]);
      expect(lines.filter((line) => line.startsWith('error'))).toEqual([]);
    });

    it('names the project of a config of one, unless it has no name', async () => {
      expect(await projectsOf(['spanish'])).toEqual([
        ['home', 'spanish'],
        ['login > logs in (failed)', 'spanish'],
      ]);
      expect(await projectsOf([''])).toEqual([
        ['home', undefined],
        ['login > logs in (failed)', undefined],
      ]);
    });
  });

  describe('the screenshots Playwright takes by itself', () => {
    const folder = mkdtempSync(join(tmpdir(), 'probara-playwright-automatic-'));
    const shot = (file: string, seed: number) => {
      const path = join(folder, file);
      writeFileSync(path, png(seed));
      return { name: 'screenshot', contentType: 'image/png', path };
    };
    const [first, second] = [shot('test-finished-1.png', 1), shot('test-finished-2.png', 2)];
    const failed = shot('test-failed-1.png', 3);
    const merged = shot(`${'a'.repeat(40)}.png`, 4);
    const own = shot('mine.png', 5);
    afterAll(() => {
      rmSync(folder, { recursive: true, force: true });
    });
    const sent = async (
      options: ProbaraPlaywrightOptions,
      ...results: Parameters<typeof fakeResult>[0][]
    ) => {
      const use = { browserName: 'webkit', viewport: { width: 390, height: 844 } };
      const reporter = reporterOf({}, { projects: [{ name: 'phone', use }] as never }, options);
      for (const result of results) reporter.onTestEnd(fakeTest({ use }), fakeResult(result));
      await reporter.onEnd();
      return fake.snapBuilds()[0]?.screenshots;
    };

    it('are sent with snapScreenshots, each named after its test, and only then', async () => {
      const passed = { attachments: [first, second, own] };
      expect(await sent({}, passed)).toBeUndefined();
      expect(await sent({ snapScreenshots: true }, passed)).toMatchObject([
        {
          name: 'login > logs in',
          browser: 'webkit',
          viewport: { width: 390, height: 844 },
          test: { retry: 0 },
        },
        { name: 'login > logs in #2' },
      ]);
    });

    it('are the ones of the failures when Playwright takes no other, also in the merge of a sharded run', async () => {
      expect(
        await sent(
          { snapScreenshots: true },
          { status: 'failed', attachments: [failed] },
          { status: 'failed', retry: 1, attachments: [merged] },
        ),
      ).toMatchObject([
        { name: 'login > logs in (failed)', kind: 'failure', test: { retry: 0 } },
        { name: 'login > logs in (failed)', kind: 'failure', test: { retry: 1 } },
      ]);
    });

    it('follow the order of the pages, whichever Playwright attached first', async () => {
      const later = Array.from({ length: 9 }, (_, index) =>
        shot(`test-finished-${index + 3}.png`, index + 10),
      );
      const failures = [2, 10].map((page) => shot(`test-failed-${page}.png`, page + 20));
      const screenshots = await sent(
        { snapScreenshots: true },
        { attachments: [...later].reverse().concat(second, first) },
        { status: 'failed', retry: 1, attachments: [...failures].reverse() },
      );
      const seeds = [1, 2, 10, 11, 12, 13, 14, 15, 16, 17, 18, 22, 30];
      expect(screenshots?.map(({ sha256 }) => sha256)).toEqual(
        seeds.map((seed) => createHash('sha256').update(png(seed)).digest('hex')),
      );
    });

    it('leave their name to a probaraSnap of the test', async () => {
      const own = await snapped(['login > logs in', 6], ['login > logs in #3', 7]);
      const screenshots = await sent(
        { snapScreenshots: true },
        { attachments: [...own, first, second] },
      );
      expect(screenshots?.map(({ name }) => name)).toEqual([
        'login > logs in',
        'login > logs in #3',
        'login > logs in #2',
        'login > logs in #4',
      ]);
      expect(lines.filter((line) => line.startsWith('error'))).toEqual([]);
    });

    it('are not the files a test attached under their name, in a merged report', async () => {
      const step = (category: string, attachments: unknown[], steps: unknown[] = []) =>
        ({ category, attachments, steps }) as never;
      const theirs = shot(`${'b'.repeat(40)}.png`, 8);
      const nested = shot(`${'c'.repeat(40)}.png`, 9);
      const attachments = [theirs, nested, merged];
      const steps = [
        step('test.step', [], [step('test.attach', [nested])]),
        step('test.attach', [theirs]),
        step('hook', [merged]),
      ];
      const screenshots = await sent({ snapScreenshots: true }, { attachments, steps });
      expect(screenshots?.map(({ name, sha256 }) => [name, sha256])).toEqual([
        ['login > logs in', createHash('sha256').update(png(4)).digest('hex')],
      ]);
    });

    it('are not the files a test pushed to its attachments, which no step holds in a merged report', async () => {
      const step = (category: string, attachments: unknown[], steps: unknown[] = []) =>
        ({ category, attachments, steps }) as never;
      const pushed = shot(`${'d'.repeat(40)}.png`, 10);
      const inHook = shot(`${'e'.repeat(40)}.png`, 11);
      const attachments = [pushed, inHook, merged];
      const steps = [step('hook', [merged], [step('hook', [inHook])]), step('pw:api', [])];
      const screenshots = await sent({ snapScreenshots: true }, { attachments, steps });
      expect(screenshots?.map(({ sha256 }) => sha256)).toEqual([
        createHash('sha256').update(png(4)).digest('hex'),
      ]);
    });

    it('are the last ones of a retried test', async () => {
      expect(
        await sent(
          { snapScreenshots: true },
          { status: 'failed', attachments: [first] },
          { retry: 1, attachments: [merged] },
        ),
      ).toMatchObject([{ name: 'login > logs in', test: { retry: 1 } }]);
    });
  });

  it('sends of a retried test each screenshot of the last attempt that took it, with its retry', async () => {
    const reporter = reporterOf();
    const test = fakeTest();
    reporter.onTestEnd(
      test,
      fakeResult({ status: 'failed', attachments: await snapped(['home', 1], ['menu', 2]) }),
    );
    reporter.onTestEnd(test, fakeResult({ retry: 1, attachments: await snapped(['home', 3]) }));

    await reporter.onEnd();

    expect(
      fake
        .snapBuilds()[0]
        ?.screenshots.map(({ name, test: taken }) => [name, (taken as { retry: number }).retry]),
    ).toEqual([
      ['menu', 0],
      ['home', 1],
    ]);
    expect(fake.requestsTo('snapUploadFile')).toHaveLength(2);
  });

  it('sends only the screenshots of a GitHub Actions job without a token that takes part in Snap', async () => {
    await fake.close();
    fake = await startFakeProbara({ token: TOKEN, snapCi: { project: 'PRB', oidc: true } });
    const env = { PROBARA_API_TOKEN: '', ...githubOidcEnv(fake.githubOidcUrl) };
    const reporter = reporterOf(env, {}, { snap: true });
    reporter.onTestEnd(
      fakeTest({ titles: ['home'] }),
      fakeResult({ attachments: await snapped(['home', 1]) }),
    );
    await reporter.onEnd();

    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([{ name: 'home' }]);
    expect(fake.reports()).toEqual([]);
    expect(fake.runs()).toEqual([]);
    expect(lines).toEqual([
      'info: The API token is not set: this job sends only its Snap screenshots, not its test results',
      expect.stringContaining('info: Sent 1 screenshot to the Snap build #1') as string,
    ]);
  });

  it('sends no Snap request and logs no Snap line for a run without screenshots, or while reporting is off', async () => {
    const reporter = reporterOf();
    reporter.onTestEnd(fakeTest(), fakeResult());
    await reporter.onEnd();
    const off = reporterOf({ PROBARA_ENABLED: 'false' });
    off.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await off.onEnd();

    expect(fake.requests.filter(({ route }) => route.startsWith('snap'))).toEqual([]);
    expect(lines.filter((line) => line.includes('Snap'))).toEqual([]);
  });

  describe('with snapFailOnUploadFailure', () => {
    const fails = { snapFailOnUploadFailure: true };
    async function ended(reporter: ProbaraPlaywrightReporter) {
      reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
      return reporter.onEnd();
    }

    it('fails the run whose screenshots were refused, and only with the option', async () => {
      const env = { PROBARA_API_TOKEN: 'prb_wrong' };
      expect(await ended(reporterOf(env, {}, fails))).toEqual({ status: 'failed' });
      expect(lines.at(-1)).toMatch(
        /^error: The run fails because its Snap screenshots were not sent/,
      );
      expect(await ended(reporterOf(env))).toBeUndefined();
      expect(await ended(reporterOf({}, {}, fails))).toBeUndefined();
    });

    it('fails a run that takes part in Snap without a token or with a wrong option, unless reporting is off', async () => {
      const without = { PROBARA_API_TOKEN: '', PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE: 'true' };
      expect(await ended(reporterOf(without, {}, { snap: true }))).toEqual({ status: 'failed' });
      expect(await ended(reporterOf(without))).toEqual({ status: 'failed' });
      expect(await ended(reporterOf({ PROBARA_PROJECT: '' }, {}, fails))).toEqual({
        status: 'failed',
      });
      expect(lines.at(-1)).toMatch(/^error: The run fails because .*project/i);
      expect(await ended(reporterOf({ PROBARA_SNAP_MODE: 'x' }, {}, fails))).toEqual({
        status: 'failed',
      });
      const off = { ...without, PROBARA_ENABLED: 'false' };
      expect(await ended(reporterOf(off, {}, { snap: true }))).toBeUndefined();
      expect(fake.requestsTo('snapCreateBuild')).toEqual([]);
    });

    it('fails on the screenshots of a build that snapBuildName does not list', async () => {
      const snapBuildName = { values: ['web'], get: () => 'mobile' };
      expect(await ended(reporterOf({}, {}, { ...fails, snapBuildName }))).toEqual({
        status: 'failed',
      });
      expect(lines.at(-1)).toContain('"mobile"');
    });

    it('never fails a run that took no screenshot, one with snap: false, or one with a wrong option of another feature', async () => {
      const wrong = { PROBARA_SNAP_MODE: 'x' };
      expect(await reporterOf(wrong, {}, fails).onEnd()).toBeUndefined();
      expect(await reporterOf({ PROBARA_API_TOKEN: '' }, {}, fails).onEnd()).toBeUndefined();
      expect(await reporterOf(wrong, {}, { ...fails, snap: true }).onEnd()).toEqual({
        status: 'failed',
      });
      const refused = { PROBARA_API_TOKEN: 'prb_wrong' };
      expect(await ended(reporterOf(refused, {}, { ...fails, snap: false }))).toBeUndefined();
      const other = { ...fails, captureOutput: 'yes' as unknown as boolean };
      expect(await ended(reporterOf({}, {}, other))).toBeUndefined();
      expect(fake.snapBuilds()).toHaveLength(1);
    });

    it('sets the exit code itself under merge-reports, which does not take it from a reporter', async () => {
      const { argv } = process;
      const once = vi.spyOn(process, 'once').mockReturnValue(process);
      const env = { PROBARA_API_TOKEN: 'prb_wrong' };
      try {
        await ended(reporterOf(env, {}, fails));
        expect(once).not.toHaveBeenCalled();
        process.argv = ['node', 'playwright', 'merge-reports', './blobs'];
        await ended(reporterOf(env, {}, fails));
        const [event, listener] = once.mock.calls[0] as [string, () => void];
        expect(event).toBe('exit');
        const { exitCode } = process;
        process.exitCode = 0;
        listener();
        expect(process.exitCode).toBe(1);
        process.exitCode = exitCode;
      } finally {
        process.argv = argv;
        once.mockRestore();
      }
    });
  });

  it('saves the screenshots of each build in the output folder, without a token or a request', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'probara-playwright-output-'));
    try {
      const names = { values: ['web', 'mobile'], get: () => 'web' };
      const env = { PROBARA_API_TOKEN: '', PROBARA_SNAP_OUTPUT: folder };
      const reporter = reporterOf(env, {}, { snapBuildName: names });
      reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
      await reporter.onEnd();
      const saved = readdirSync(folder).map((name) => [
        name.replace(/-[0-9a-f]{12}$/, ''),
        readdirSync(join(folder, name)).length,
      ]);
      expect(saved).toEqual([
        ['mobile', 1],
        ['web', 3],
      ]);
      expect(fake.requests).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('sends the build of a run that took no screenshot with snap and snapAllowEmpty', async () => {
    await reporterOf({}, {}, { snapAllowEmpty: true }).onEnd();
    expect(fake.snapBuilds()).toEqual([]);
    await reporterOf({}, {}, { snap: true, snapAllowEmpty: true }).onEnd();
    expect(fake.snapBuilds()).toMatchObject([{ jobStatus: 'progress', screenshots: [] }]);
  });

  it('compares the run as snapDiff says', async () => {
    const reporter = reporterOf({ PROBARA_SNAP_DIFF: 'relaxed' });
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await reporter.onEnd();
    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([{ diff: 'relaxed' }]);
  });

  it('sends the screenshots of a repeated test once per repeat', async () => {
    const reporter = reporterOf();
    for (const repeatEachIndex of [0, 1, 2]) {
      reporter.onTestEnd(
        fakeTest({ id: `t${repeatEachIndex}`, repeatEachIndex }),
        fakeResult({ attachments: await snapped(['home', repeatEachIndex]) }),
      );
    }

    await reporter.onEnd();

    const sent = fake.snapBuilds()[0]?.screenshots as { name: string; repeat?: number }[];
    expect(sent.map(({ name, repeat }) => [name, repeat])).toEqual([
      ['home', undefined],
      ['home', 1],
      ['home', 2],
    ]);
    expect(lines.filter((line) => line.startsWith('warn:'))).toEqual([]);
  });

  it('sends the screenshots of each test to the build its snapBuildName names', async () => {
    const reporter = reporterOf(
      {},
      {},
      {
        snapBuildName: {
          values: ['desktop', 'mobile', 'unused'],
          get: (test) => (test.title.includes('phone') ? 'mobile' : 'desktop'),
        },
      },
    );
    reporter.onTestEnd(
      fakeTest({ titles: ['on a phone'] }),
      fakeResult({ attachments: await snapped(['home', 1]) }),
    );
    reporter.onTestEnd(
      fakeTest({ titles: ['on a desktop'] }),
      fakeResult({ attachments: await snapped(['home', 2]) }),
    );

    await reporter.onEnd();

    expect(
      fake.requestsTo('snapCreateBuild').map(({ body }) => (body as { name: string }).name),
    ).toEqual(['desktop', 'mobile']);
    expect(fake.snapBuilds().map(({ screenshots }) => screenshots.length)).toEqual([1, 1]);
  });

  it('finalizes every build name in each shard, also those without screenshots there', async () => {
    const reporter = reporterOf(
      { PROBARA_SNAP_NONCE: 'nightly-7' },
      { shard: { current: 1, total: 2 } },
      { snap: true, snapBuildName: { values: ['desktop', 'mobile'], get: () => 'desktop' } },
    );
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));

    await reporter.onEnd();

    expect(
      fake
        .requestsTo('snapFinalizeShard')
        .map(({ body }) => (body as { screenshots: [] }).screenshots.length),
    ).toEqual([1, 0]);
  });

  it('leaves out, with an error, the screenshots of a build name its values do not list', async () => {
    const reporter = reporterOf(
      {},
      {},
      { snapBuildName: { values: ['desktop'], get: () => 'tablet' } },
    );
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));

    await reporter.onEnd();

    expect(fake.requestsTo('snapCreateBuild')).toEqual([]);
    expect(lines).toContain(
      'error: Could not send the Snap screenshots of the build "tablet": the values of snapBuildName do not list it',
    );
  });

  it('turns reporting off on a snapBuildName without its values', async () => {
    const reporter = reporterOf({}, {}, { snapBuildName: { values: [], get: () => 'a' } });
    reporter.onTestEnd(fakeTest(), fakeResult());
    await reporter.onEnd();

    expect(lines).toEqual([
      'error: Probara reporting is off: snapBuildName must be a string, or { values, get } with at least one build name in values',
    ]);
  });

  it('hands its workers the capture defaults, until the run ends', async () => {
    const reporter = reporterOf({}, {}, { snapDefaults: { hide: ['.clock'] } });
    expect(process.env['PROBARA_SNAP_DEFAULTS']).toBe('{"hide":[".clock"]}');

    await reporter.onEnd();

    expect(process.env['PROBARA_SNAP_DEFAULTS']).toBeUndefined();
  });

  it('turns reporting off on capture defaults it cannot use', async () => {
    const reporter = reporterOf({}, {}, { snapDefaults: { quality: 200 } });
    reporter.onTestEnd(fakeTest(), fakeResult());
    await reporter.onEnd();

    expect(lines).toEqual([
      'error: Probara reporting is off: snapDefaults: quality must be a whole number from 0 to 100',
    ]);
  });

  it('warns once of the Chromium flags that keep text the same on every machine, in a run that took screenshots', async () => {
    const project = (name: string, use: object) =>
      ({ name, use }) as FullConfig['projects'][number];
    const projects = [
      project('chrome', { browserName: 'chromium' }),
      project('phone', { defaultBrowserType: 'chromium' }),
      project('gecko', { browserName: 'firefox' }),
      project('set', {
        launchOptions: { args: ['--disable-lcd-text', '--font-render-hinting=none'] },
      }),
    ];
    const none = reporterOf({}, { projects });
    none.onTestEnd(fakeTest(), fakeResult());
    await none.onEnd();
    expect(lines.filter((line) => line.startsWith('warn: '))).toEqual([]);

    const some = reporterOf({}, { projects });
    some.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));
    await some.onEnd();

    expect(lines.filter((line) => line.startsWith('warn: '))).toEqual([
      'warn: The text of Snap screenshots may differ between machines: add --disable-lcd-text and --font-render-hinting=none to the launchOptions.args of the Chromium projects "chrome" and "phone"',
    ]);
  });

  it('logs what Probara says at the screenshot limit of the plan, and never throws into Playwright', async () => {
    await fake.close();
    fake = await startFakeProbara({ token: TOKEN, snapScreenshotAllowance: 0 });
    const reporter = reporterOf();
    reporter.onTestEnd(fakeTest(), fakeResult({ attachments: await snapped(['home', 1]) }));

    await expect(reporter.onEnd()).resolves.toBeUndefined();

    expect(lines.filter((line) => line.startsWith('error: '))).toEqual([
      'error: Could not send the Snap screenshots: Probara answered 409 snap_screenshot_limit_reached: The monthly Snap screenshot allowance of the plan is used up',
    ]);
    expect(fake.runs().map((run) => run.results.length)).toEqual([1]);
    expect(lines.join('\n')).not.toContain(TOKEN);
  });
});
