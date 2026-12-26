/**
 * Probara Snap in the reporter: the screenshots `probaraSnap` handed over go out as one shard of a build at the end of
 * the run, never as result attachments, against the fake Probara.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  githubOidcEnv,
  startFakeProbara,
  type FakeProbara,
} from '@probara/test-support/fake-probara';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import ProbaraVitestReporter from './reporter.js';
import type { ProbaraVitestOptions } from './options.js';
import { VERSION } from './version.js';
import { SNAP_CONTENT_TYPE, SNAP_IMAGE_CONTENT_TYPE, SNAP_NAME } from '@probara/core';

const ROOT = '/work/shop';
const TOKEN = 'prb_test_T0KEN_must_never_leak_42';
const COMMIT = 'a'.repeat(40);

const scratch = mkdtempSync(join(tmpdir(), 'probara-vitest-reporter-snap-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The lines `probaraSnap(name)` leaves on an attempt, with their copies in `filesDir`. */
function snapped(filesDir: string, name: string, seed: number) {
  mkdirSync(join(filesDir, 'files'), { recursive: true });
  const copy = (content: string | Uint8Array): string => {
    const id = randomUUID();
    writeFileSync(join(filesDir, 'files', id), content);
    return id;
  };
  const line = { type: 'attachment', file: '', test: '', attempt: 0, name: SNAP_NAME };
  return [
    {
      ...line,
      contentType: SNAP_CONTENT_TYPE,
      copy: copy(
        JSON.stringify({ name, viewport: { width: 414, height: 896 }, colorMode: 'light' }),
      ),
      body: 'text',
    },
    {
      ...line,
      contentType: SNAP_IMAGE_CONTENT_TYPE,
      copy: copy(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed])),
      body: 'bytes',
    },
  ];
}

/** One file with one test of a browser project, whose attempts left `attempts` lines each. */
function moduleOf(
  file: string,
  title: string,
  filesDir: string,
  attempts: unknown[][],
  facts: Record<string, unknown> = {},
) {
  const module = { moduleId: `${ROOT}/tests/${file}` };
  const test = {
    id: `${file}-${title}`,
    parent: { type: 'module' },
    module,
    name: title,
    options: { mode: 'run' },
    meta: () => ({
      probara: {
        filesDir,
        attempts: attempts.map((lines, retry) => ({
          repeat: 0,
          retry,
          startedAt: 1,
          startedMs: 1,
          errorsFrom: 0,
          errors: [],
          lines,
        })),
      },
    }),
    result: () => ({ state: 'passed', errors: [] }),
    diagnostic: () => ({
      duration: 1,
      startTime: 1,
      retryCount: attempts.length - 1,
      repeatCount: 0,
    }),
    annotations: () => [],
    ...facts,
  };
  return {
    ...module,
    project: { name: 'chromium', config: { browser: { enabled: true, name: 'chromium' } } },
    state: () => 'passed',
    errors: () => [],
    children: { allTests: () => [test][Symbol.iterator](), allSuites: () => [][Symbol.iterator]() },
  } as never;
}

describe('ProbaraVitestReporter with Snap screenshots', () => {
  let fake: FakeProbara;
  let lines: string[];
  let filesDir: string;

  beforeEach(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    lines = [];
    filesDir = mkdtempSync(join(scratch, 'run-'));
  });

  afterEach(async () => {
    await fake.close();
  });

  async function run(
    modules: never[],
    {
      env = {},
      config = {},
      options = {},
      version,
      filters,
      reason,
      projects = [],
    }: {
      projects?: string[];
      version?: string;
      filters?: string[];
      reason?: 'passed' | 'failed' | 'interrupted';
      env?: Record<string, string>;
      config?: Record<string, unknown>;
      options?: ProbaraVitestOptions;
    } = {},
  ): Promise<void> {
    const logger = {
      log: (message: string) => lines.push(message),
      warn: (message: string) => lines.push(message),
      error: (message: string) => lines.push(message),
    };
    const reporter = new ProbaraVitestReporter({
      ...options,
      env: {
        PROBARA_API_TOKEN: TOKEN,
        PROBARA_PROJECT: 'PRB',
        PROBARA_BASE_URL: fake.baseUrl,
        PROBARA_COMMIT: COMMIT,
        PROBARA_BRANCH: 'feat/cart',
        ...env,
      },
    });
    reporter.onInit({
      config: { root: ROOT, ...config },
      logger,
      projects: projects.map((name) => ({ name })),
      ...(version === undefined ? {} : { version }),
      ...(filters === undefined ? {} : { filenamePattern: filters }),
    } as never);
    await reporter.onTestRunStart();
    await reporter.onTestRunEnd(modules, [], reason);
  }

  const snapRequests = () => fake.requests.filter(({ route }) => route.startsWith('snap'));
  const snapLines = () =>
    lines.filter((line) => /snap/i.test(line) && !line.includes('may get no baseline'));

  it('uploads the screenshots at the end of the run as one build, each with its test and the browser, linked to the run', async () => {
    await run([
      moduleOf('cart.test.ts', 'PRB-7 renders the cart', filesDir, [
        [...snapped(filesDir, 'cart', 1), ...snapped(filesDir, 'cart-menu', 2)],
      ]),
      moduleOf('home.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 3)]),
    ]);

    const [build] = fake.snapBuilds();
    expect(fake.snapBuilds()).toHaveLength(1);
    expect(build).toMatchObject({
      commit: COMMIT,
      branch: 'feat/cart',
      jobStatus: 'progress',
      runUlid: fake.runs()[0]?.ulid,
    });
    const sent = fake.reports().flatMap((report) => report.results);
    expect(build?.screenshots).toMatchObject([
      {
        name: 'cart',
        browser: 'chromium',
        viewport: { width: 414, height: 896 },
        colorMode: 'light',
        test: {
          automationKey: sent[0]?.automationKey,
          caseDisplayIds: ['PRB-7'],
          file: 'tests/cart.test.ts',
          retry: 0,
        },
      },
      { name: 'cart-menu', test: { automationKey: sent[0]?.automationKey, captureIndex: 1 } },
      { name: 'cart', test: { automationKey: sent[1]?.automationKey } },
    ]);
    expect(sent[0]?.automationKey).toBe('tests/cart.test.ts > renders the cart');
    expect(snapLines()).toEqual([
      expect.stringContaining('Sent 3 screenshots to the Snap build #1 (3 new files)'),
    ]);
  });

  it('sends only the screenshots of a GitHub Actions job without a token that takes part in Snap', async () => {
    await fake.close();
    fake = await startFakeProbara({ token: TOKEN, snapCi: { project: 'PRB', oidc: true } });
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)])], {
      env: { PROBARA_API_TOKEN: '', ...githubOidcEnv(fake.githubOidcUrl) },
      options: { snap: true },
    });

    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([{ name: 'cart' }]);
    expect(fake.runs()).toEqual([]);
    expect(fake.reports()).toEqual([]);
    expect(lines.filter((line) => /API token|error/i.test(line))).toEqual([
      expect.stringContaining(
        'The API token is not set: this job sends only its Snap screenshots, not its test results',
      ),
    ]);
  });

  it('sends with each screenshot the reporter, Vitest, the page and where its test is declared, its retries, annotations and tags', async () => {
    const description = snapped(filesDir, 'cart', 4);
    await run(
      [
        moduleOf('cart.test.ts', 'renders', filesDir, [description], {
          location: { line: 12, column: 3 },
          options: { mode: 'run', retry: 2 },
          tags: ['smoke'],
          annotations: () => [
            {
              type: 'issue',
              message: 'SHOP-9',
              location: { file: join(ROOT, 'tests/cart.test.ts'), line: 14, column: 9 },
            },
          ],
        }),
      ],
      { version: '4.1.11' },
    );

    expect(fake.snapBuilds()[0]?.screenshots).toEqual([
      {
        name: 'cart',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        browser: 'chromium',
        viewport: { width: 414, height: 896 },
        colorMode: 'light',
        sdk: { name: '@probara/vitest-reporter', version: VERSION },
        automationLibrary: { name: 'vitest', version: '4.1.11' },
        test: {
          automationKey: 'tests/cart.test.ts > renders',
          project: 'chromium',
          titlePath: ['renders'],
          file: 'tests/cart.test.ts',
          line: 12,
          column: 3,
          retry: 0,
          retries: 2,
          captureIndex: 0,
          annotations: [
            { type: 'issue', description: 'SHOP-9', file: 'tests/cart.test.ts', line: 14 },
          ],
          tags: ['smoke'],
        },
      },
    ]);
  });

  it('reads the retries of a retry option given as an object, and sends what Vitest does not say as nothing', async () => {
    await run([
      moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 5)], {
        options: { mode: 'run', retry: { count: 3 } },
      }),
    ]);

    expect(fake.snapBuilds()[0]?.screenshots).toEqual([
      {
        name: 'cart',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        browser: 'chromium',
        viewport: { width: 414, height: 896 },
        colorMode: 'light',
        sdk: { name: '@probara/vitest-reporter', version: VERSION },
        test: {
          automationKey: 'tests/cart.test.ts > renders',
          project: 'chromium',
          titlePath: ['renders'],
          file: 'tests/cart.test.ts',
          retry: 0,
          retries: 3,
          captureIndex: 0,
        },
      },
    ]);
  });

  it('takes the retries of the project config for a test without its own retry option', async () => {
    await run([
      moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 6)], {
        project: { config: { retry: 1 } },
      }),
    ]);

    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([{ test: { retries: 1 } }]);
  });

  it('keeps the screenshots out of the result attachments', async () => {
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)])]);

    expect(fake.snapFiles()).toHaveLength(1);
    expect(fake.stagedFiles()).toEqual([]);
  });

  describe('of a config with projects', () => {
    const inProject = (name: string, seed: number) =>
      ({
        ...(moduleOf('cart.test.ts', 'renders', filesDir, [
          snapped(filesDir, 'cart', seed),
        ]) as object),
        project: { name, config: { browser: { enabled: true, name: 'chromium' } } },
      }) as never;
    const sentProjects = () =>
      fake
        .snapBuilds()
        .flatMap(({ screenshots }) =>
          screenshots.map(({ test }) => (test as { project?: string }).project),
        );

    it('sends a file two projects run as two screenshots, each with its project', async () => {
      await run([inProject('light', 1), inProject('dark', 2)], { projects: ['light', 'dark'] });

      expect(sentProjects()).toEqual(['light', 'dark']);
      expect(lines.filter((line) => line.includes('Could not'))).toEqual([]);
    });

    it('names the project of a config of one, unless it has no name', async () => {
      await run([inProject('light', 1)], { projects: ['light'] });
      await run([inProject('', 1)], { projects: [''] });

      expect(sentProjects()).toEqual(['light', undefined]);
    });
  });

  it('sends of a retried test each screenshot of the last attempt that took it, with its retry', async () => {
    await run([
      moduleOf('cart.test.ts', 'renders', filesDir, [
        [...snapped(filesDir, 'cart', 1), ...snapped(filesDir, 'first-only', 2)],
        snapped(filesDir, 'cart', 3),
      ]),
    ]);

    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([
      { name: 'first-only', test: { retry: 0 } },
      { name: 'cart', test: { retry: 1 } },
    ]);
  });

  it('sends no Snap request and logs no Snap line for a run without screenshots, sharded or not', async () => {
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [[]])]);
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [[]])], {
      config: { shard: { index: 2, count: 2 } },
    });

    expect(fake.reports()).toHaveLength(2);
    expect(snapRequests()).toEqual([]);
    expect(snapLines()).toEqual([]);
  });

  it('finalizes the shard of a sharded run that took no screenshot, with the snap option on', async () => {
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [[]])], {
      env: { PROBARA_SNAP: 'true', PROBARA_SNAP_NONCE: 'nightly-7' },
      config: { shard: { index: 2, count: 2 } },
    });

    expect(fake.requestsTo('snapCreateBuild').map(({ body }) => body)).toMatchObject([
      { ciNonce: 'nightly-7', shard: { index: 1, total: 2 }, files: [] },
    ]);
    expect(fake.requestsTo('snapFinalizeShard').map(({ body }) => body)).toEqual([
      { screenshots: [] },
    ]);
    expect(snapLines()).toEqual([]);
  });

  it('joins the build of a nonce that was set without a shard, without screenshots too when snap is on', async () => {
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)])], {
      env: { PROBARA_SNAP_NONCE: 'nightly-7' },
    });
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [[]])], {
      options: { snap: true, snapNonce: 'nightly-7' },
    });

    expect(fake.snapBuilds()).toMatchObject([
      { ciNonce: 'nightly-7', shardTotal: null, jobStatus: 'pending' },
    ]);
    expect(fake.snapBuilds()[0]?.shards).toHaveLength(2);
  });

  it('sends the base branch and the pull request of the options over their variables', async () => {
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)])], {
      env: { PROBARA_SNAP_BASE_BRANCH: 'develop', PROBARA_SNAP_PULL_REQUEST: '40' },
      options: { snapBaseBranch: 'release' },
    });

    expect(fake.requestsTo('snapCreateBuild')[0]?.body).toMatchObject({
      baseBranch: 'release',
      pullRequestNumber: 40,
    });
  });

  it('sends what the build is and how the tests of the shard went', async () => {
    const cart = () =>
      moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)]);
    const before = Date.now();
    await run([cart()], {
      env: { PROBARA_SNAP_MODE: 'monitoring', PROBARA_SNAP_REFERENCE_BRANCH: 'release' },
      options: { snapSubset: true, snapReferenceBranch: 'develop' },
      reason: 'failed',
    });
    await run([cart()], { config: { mergeReports: 'blobs' }, reason: 'passed' });

    const [build, merged] = fake.snapBuilds();
    expect(build?.options).toMatchObject({
      mode: 'monitoring',
      subset: true,
      referenceBranch: 'develop',
    });
    const report = build?.shards[0]?.testReport as { startedAt: number; durationMs: number };
    expect(report).toMatchObject({ status: 'failed' });
    expect(report.startedAt).toBeGreaterThanOrEqual(before);
    expect(report.durationMs).toBeLessThanOrEqual(Date.now() - before);
    expect(merged?.shards[0]?.testReport).toEqual({ status: 'passed' });
  });

  it('sends a skipped build for a run that takes no screenshot, without the snap option too', async () => {
    await run([], { options: { snapSkipped: true } });
    expect(fake.snapBuilds()).toMatchObject([
      { options: { skipped: true }, jobStatus: 'complete' },
    ]);
  });

  it('sends a subset when Vitest ran what changed, also without screenshots, unless snapSubset says otherwise', async () => {
    const options = { snap: true };
    await run([], { config: { changed: 'origin/main' }, options });
    await run([], { config: { related: ['src/cart.ts'] }, options });
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)])], {
      config: { changed: true },
      options: { snap: true, snapSubset: false },
    });

    expect(fake.snapBuilds().map((build) => build.options.subset)).toEqual([true, true, false]);
    expect(lines.filter((line) => line.includes('ran a part of the tests'))).toHaveLength(2);
  });

  it('warns when what changed holds no visual test and the snap option is off, since no build is sent', async () => {
    await run([], { config: { changed: 'origin/main' }, options: { snapBuildName: 'mobile' } });
    await run([], { options: { snapSubset: true } });

    expect(fake.snapBuilds()).toEqual([]);
    const warning = expect.stringMatching(/no Snap build.*set snap: true/) as unknown;
    expect(snapLines()).toEqual([warning, warning]);
    await run([], { config: { changed: 'origin/main' } });
    expect(snapLines()).toHaveLength(2);
  });

  it('says what to set for a filter by name or file, and sends a whole build', async () => {
    const cart = () =>
      moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)]);
    await run([cart()], { config: { testNamePattern: /cart/ } });
    await run([cart()], { filters: ['tests/cart'] });

    expect(fake.snapBuilds().map((build) => build.options.subset)).toEqual([false, false]);
    const hints = lines.filter((line) => line.includes('set snapSubset: true'));
    expect(hints).toEqual([
      expect.stringContaining('--testNamePattern filters'),
      expect.stringContaining('tests/cart filters'),
    ]);
  });

  it('uploads the screenshots of a shard without the snap option, and warns once that the build needs it', async () => {
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)])], {
      options: { snapNonce: 'nightly-7', snapBuildName: 'mobile' },
      config: { shard: { index: 1, count: 2 } },
    });

    expect(fake.requestsTo('snapCreateBuild').map(({ body }) => body)).toMatchObject([
      { name: 'mobile', ciNonce: 'nightly-7', shard: { index: 0, total: 2 } },
    ]);
    expect(lines.filter((line) => line.includes('snap option'))).toEqual([
      expect.stringContaining(
        'This sharded run sends Probara Snap screenshots without the snap option: set snap: true (PROBARA_SNAP=true) in every shard, or the build will not complete when a shard takes no screenshot',
      ),
    ]);
  });

  it('asks for a nonce only in a sharded run that takes part in Snap', async () => {
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [[]])], {
      config: { shard: { index: 1, count: 2 } },
    });
    expect(lines.filter((line) => line.includes('nonce'))).toEqual([]);

    await run([moduleOf('cart.test.ts', 'renders', filesDir, [[]])], {
      options: { snap: true },
      config: { shard: { index: 1, count: 2 } },
    });
    expect(lines.filter((line) => line.includes('nonce'))).toEqual([
      expect.stringContaining('a sharded run needs a nonce its shards share'),
    ]);
    expect(snapRequests()).toEqual([]);
  });

  describe('with snapFailOnUploadFailure', () => {
    const modules = () => [moduleOf('cart.test.ts', 'a', filesDir, [snapped(filesDir, 'cart', 1)])];
    const options = { snapFailOnUploadFailure: true };
    const refused = { PROBARA_API_TOKEN: 'prb_wrong' };
    let exitCode: typeof process.exitCode;
    beforeEach(() => {
      exitCode = process.exitCode;
      process.exitCode = undefined;
    });
    afterEach(() => {
      process.exitCode = exitCode;
    });

    it('sets the exit code of a run whose screenshots were refused, and only with the option', async () => {
      await run(modules(), { env: refused });
      await run(modules(), { options });
      expect(process.exitCode).toBeUndefined();
      await run(modules(), { env: refused, options });
      expect(process.exitCode).toBe(1);
      expect(lines.at(-1)).toContain('The run fails because its Snap screenshots were not sent');
    });

    it('fails a run that takes part in Snap without a token, never one that watches or is turned off', async () => {
      const env = { PROBARA_API_TOKEN: '' };
      await run(modules(), { env, options, config: { watch: true } });
      await run(modules(), { env: { ...env, PROBARA_ENABLED: 'false' }, options });
      expect(process.exitCode).toBeUndefined();
      await run(modules(), { env, options });
      expect(process.exitCode).toBe(1);
      expect(lines.at(-1)).toMatch(/The run fails because .*token/i);
    });

    it('fails on a wrong Snap option when the run takes part, never without a screenshot, with snap: false or on another option', async () => {
      const wrong = { ...options, snapMode: 'x' as 'ci' };
      await run([], { options: wrong });
      await run([], { env: { PROBARA_API_TOKEN: '' }, options });
      await run(modules(), { env: refused, options: { ...options, snap: false } });
      await run(modules(), { options: { ...options, captureOutput: 'x' as unknown as boolean } });
      expect(process.exitCode).toBeUndefined();
      expect(fake.snapBuilds()).toHaveLength(1);
      await run(modules(), { options: wrong });
      expect(process.exitCode).toBe(1);
      expect(lines.at(-1)).toContain('snapMode must be ci or monitoring');
    });
  });

  it('saves the screenshots in the output folder instead of sending them, without a token', async () => {
    const folder = join(scratch, 'saved');
    await run([moduleOf('cart.test.ts', 'a', filesDir, [snapped(filesDir, 'cart', 1)])], {
      env: { PROBARA_API_TOKEN: '' },
      options: { snapOutput: folder },
    });
    const [own = ''] = readdirSync(folder);
    expect(readdirSync(join(folder, own))).toEqual([
      'build.probara.json',
      expect.stringMatching(/^cart-.*\.png$/),
      expect.stringMatching(/^cart-.*\.png\.probara\.json$/),
    ]);
    expect(fake.requests).toEqual([]);
  });

  it('sends the build of a run that took no screenshot with snap and snapAllowEmpty', async () => {
    await run([], { options: { snapAllowEmpty: true } });
    expect(fake.snapBuilds()).toEqual([]);
    await run([], { options: { snap: true, snapAllowEmpty: true } });
    expect(fake.snapBuilds()).toMatchObject([{ jobStatus: 'progress', screenshots: [] }]);
  });

  it('sends no build from a watch session, and keeps the screenshots out of its results', async () => {
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)])], {
      config: { watch: true },
    });

    expect(fake.reports().flatMap((report) => report.results)).toHaveLength(1);
    expect(fake.stagedFiles()).toEqual([]);
    expect(snapRequests()).toEqual([]);
    expect(snapLines()).toEqual([]);
  });

  it('sends nothing from a shard that writes a blob, even with the snap option: the merge run uploads', async () => {
    await run([moduleOf('cart.test.ts', 'renders', filesDir, [snapped(filesDir, 'cart', 1)])], {
      env: { PROBARA_SNAP: 'true', PROBARA_SNAP_NONCE: 'nightly-7' },
      config: { shard: { index: 1, count: 2 }, reporters: [['blob', {}]] },
    });

    expect(fake.requests).toEqual([]);
  });
});
