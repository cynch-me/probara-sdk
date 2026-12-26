/**
 * Probara Snap in the plugin: the screenshots `cy.probaraSnap` handed over leave the results they travelled with and
 * go out as one build at `after:run`, on a fake of what Cypress hands the plugin, against a fake Probara.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  githubOidcEnv,
  startFakeProbara,
  type FakeProbara,
} from '@probara/test-support/fake-probara';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetRun } from './run.js';
import {
  failOnExit,
  resultsFile,
  screenshotsFile,
  sessionDir,
  writeJson,
} from './session-files.js';
import { probaraNodeEvents } from './setup.js';
import { VERSION } from './version.js';
import {
  readRunVerdicts,
  SNAP_CONTENT_TYPE,
  SNAP_IMAGE_CONTENT_TYPE,
  SNAP_NAME,
} from '@probara/core';
import { fakePlugin, type FakePlugin } from '../test/support/cypress-fakes.js';

const TOKEN = 'prb_test_T0KEN_must_never_leak_42';
const SPEC = 'cypress/e2e/cart.cy.js';
const COMMIT = 'a'.repeat(40);
const DIR = sessionDir(process.ppid);

const scratch = mkdtempSync(join(tmpdir(), 'probara-cypress-reporter-snap-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

let fake: FakeProbara;
let lines: string[];
let files = 0;

function fileOf(content: string | Uint8Array): string {
  files += 1;
  const path = join(scratch, `file-${String(files)}`);
  writeFileSync(path, content);
  return path;
}

/** The two attachments `cy.probaraSnap(name)` leaves on an attempt, as the reporter process hands them over. */
function snapped(name: string, seed: number): Record<string, unknown>[] {
  return [
    {
      name: SNAP_NAME,
      contentType: SNAP_CONTENT_TYPE,
      path: fileOf(
        JSON.stringify({ name, viewport: { width: 1000, height: 660 }, colorMode: 'light' }),
      ),
    },
    {
      name: SNAP_NAME,
      contentType: SNAP_IMAGE_CONTENT_TYPE,
      path: fileOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed])),
    },
  ];
}

/** One result of the spec, as a reporter of this package hands it over, with the test it is of. */
function resultOf(
  title: string,
  status: string,
  attachments: Record<string, unknown>[] = [],
  extra: Record<string, unknown> = {},
) {
  return {
    test: JSON.stringify([SPEC, title]),
    input: {
      identity: { file: SPEC, titlePath: [title] },
      status,
      suitePath: [SPEC],
      ...(attachments.length === 0 ? {} : { attachments }),
      ...extra,
    },
  };
}

function plugin(options: Record<string, unknown> = {}, config = {}): FakePlugin {
  const write = (level: string) => (message: string) => {
    lines.push(`${level}: ${message}`);
  };
  const events = fakePlugin(config);
  events.config.reporterOptions = {
    projectId: 'SHOP',
    logger: {
      debug: write('debug'),
      info: write('info'),
      warn: write('warn'),
      error: write('error'),
    },
    env: {
      PROBARA_API_TOKEN: TOKEN,
      PROBARA_PROJECT: 'SHOP',
      PROBARA_BASE_URL: fake.baseUrl,
      PROBARA_COMMIT: COMMIT,
      PROBARA_BRANCH: 'feat/cart',
    },
    ...options,
  };
  return events;
}

/** A whole run of one spec whose reporter handed `results` over. */
async function run(
  events: FakePlugin,
  results: readonly Record<string, unknown>[],
  beforeRun: { browser?: { name?: string }; parallel?: boolean } = {
    browser: { name: 'electron' },
  },
  afterRun: Record<string, unknown> = { totalDuration: 1 },
): Promise<void> {
  probaraNodeEvents(events.on, events.config);
  await events.emit('before:run', beforeRun);
  await events.emit('before:spec', { relative: SPEC });
  writeJson(DIR, resultsFile(SPEC), { spec: SPEC, results, ignored: 0 });
  await events.emit(
    'after:spec',
    { relative: SPEC },
    { stats: { tests: 1, failures: 0 }, video: null },
  );
  await events.emit('after:run', afterRun);
}

/** The variables the reporter of a fake plugin reads, to add those of a CI to. */
function reporterEnv(events: FakePlugin): Record<string, string> {
  return (events.config.reporterOptions as { env: Record<string, string> }).env;
}

function snapLines(): string[] {
  return lines.filter(
    (line) =>
      /snap/i.test(line) && !line.startsWith('debug:') && !line.includes('may get no baseline'),
  );
}

beforeEach(async () => {
  resetRun();
  lines = [];
  fake = await startFakeProbara({ token: TOKEN });
});

afterEach(async () => {
  resetRun();
  await fake.close();
});

describe('the plugin of a run whose tests call cy.probaraSnap', () => {
  it('sends the screenshots as one build of the run, each with its test as the results name it', async () => {
    await run(plugin(), [
      resultOf('Cart adds an item', 'passed', [...snapped('cart', 1), ...snapped('cart-full', 2)]),
      resultOf('Cart pays', 'passed', snapped('cart', 3), { caseDisplayId: 'SHOP-7' }),
    ]);

    const results = fake.reports().flatMap((report) => report.results);
    expect(fake.snapBuilds()).toMatchObject([
      { commit: COMMIT, branch: 'feat/cart', jobStatus: 'progress', runUlid: fake.runs()[0]?.ulid },
    ]);
    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([
      {
        name: 'cart',
        browser: 'electron',
        viewport: { width: 1000, height: 660 },
        colorMode: 'light',
        test: { automationKey: results[0]?.automationKey, file: SPEC, retry: 0 },
      },
      { name: 'cart-full', test: { automationKey: results[0]?.automationKey } },
      {
        name: 'cart',
        test: { automationKey: results[1]?.automationKey, caseDisplayIds: ['SHOP-7'] },
      },
    ]);
    expect(results.map((result) => result.automationKey)).toEqual([
      `${SPEC} > Cart adds an item`,
      `${SPEC} > Cart pays`,
    ]);
    expect(fake.requestsTo('snapCreateBuild')[0]?.body).not.toHaveProperty('ciNonce');
    expect(snapLines()).toEqual([
      `info: Sent 3 screenshots to the Snap build #1 (3 new files): ${fake.baseUrl}/projects/SHOP/snap/${fake.snapBuilds()[0]?.ulid ?? ''}`,
    ]);
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('sends only the screenshots of a GitHub Actions job without a token that takes part in Snap', async () => {
    await fake.close();
    fake = await startFakeProbara({ token: TOKEN, snapCi: { project: 'SHOP', oidc: true } });
    const events = plugin({ snap: true });
    Object.assign(reporterEnv(events), {
      PROBARA_API_TOKEN: '',
      ...githubOidcEnv(fake.githubOidcUrl),
    });
    await run(events, [resultOf('Cart adds an item', 'passed', snapped('cart', 1))]);

    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([{ name: 'cart' }]);
    expect(fake.runs()).toEqual([]);
    expect(fake.reports()).toEqual([]);
    expect(lines.filter((line) => /API token|error:/.test(line))).toEqual([
      'info: The API token is not set: this job sends only its Snap screenshots, not its test results',
    ]);
  });

  it('sends with each screenshot the reporter, the page, the browser version, Cypress and the retries its description holds', async () => {
    const description = fileOf(
      JSON.stringify({
        name: 'cart',
        viewport: { width: 1000, height: 660 },
        colorMode: 'light',
        url: 'http://localhost:8080/cart',
        browserVersion: '131.0.6778.85',
        automationLibrary: { name: 'cypress', version: '14.2.0' },
        retries: 2,
      }),
    );
    const image = fileOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]));

    await run(
      plugin(),
      [
        resultOf('Cart adds an item', 'passed', [
          { name: SNAP_NAME, contentType: SNAP_CONTENT_TYPE, path: description },
          { name: SNAP_NAME, contentType: SNAP_IMAGE_CONTENT_TYPE, path: image },
        ]),
      ],
      { browser: { name: 'chrome' } },
    );

    expect(fake.snapBuilds()[0]?.screenshots).toEqual([
      {
        name: 'cart',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        browser: 'chrome',
        browserVersion: '131.0.6778.85',
        url: 'http://localhost:8080/cart',
        viewport: { width: 1000, height: 660 },
        colorMode: 'light',
        sdk: { name: '@probara/cypress-reporter', version: VERSION },
        automationLibrary: { name: 'cypress', version: '14.2.0' },
        test: {
          automationKey: `${SPEC} > Cart adds an item`,
          titlePath: ['Cart adds an item'],
          file: SPEC,
          retry: 0,
          retries: 2,
          captureIndex: 0,
        },
      },
    ]);
  });

  it('keeps the screenshots out of the attachments of the results, and the other attachments in them', async () => {
    const note = fileOf('a note');
    await run(plugin(), [
      resultOf('Cart adds an item', 'passed', [
        { name: 'note.txt', contentType: 'text/plain', path: note },
        ...snapped('cart', 1),
      ]),
    ]);

    expect(fake.stagedFiles().map((file) => file.type)).toEqual(['text/plain']);
  });

  it('sends of a retried test each screenshot of the last attempt that took it', async () => {
    await run(plugin(), [
      resultOf('Cart adds an item', 'failed', [...snapped('cart', 1), ...snapped('first-only', 2)]),
      resultOf('Cart adds an item', 'passed', snapped('cart', 3)),
    ]);

    const sent = (fake.snapBuilds()[0]?.screenshots ?? []) as unknown as {
      name: string;
      test: { retry: number };
    }[];
    expect(sent.map(({ name, test }) => [name, test.retry])).toEqual([
      ['first-only', 0],
      ['cart', 1],
    ]);
  });

  it('names the build with snapBuildName', async () => {
    await run(plugin({ snapBuildName: 'mobile' }), [
      resultOf('Cart adds an item', 'passed', snapped('cart', 1)),
    ]);

    expect(fake.snapBuilds().map((build) => build.name)).toEqual(['mobile']);
  });

  it('sends and logs nothing of Snap in a run that took no screenshot', async () => {
    await run(plugin(), [resultOf('Cart adds an item', 'passed')]);

    expect(fake.requests.filter(({ route }) => route.startsWith('snap'))).toEqual([]);
    expect(lines.filter((line) => /snap/i.test(line))).toEqual([]);
  });

  it('joins the build of the nonce without a shard total when snap is on, even from a machine without screenshots', async () => {
    const options = { snap: true, snapNonce: 'pipeline-7' };
    await run(plugin(options), [resultOf('Cart adds an item', 'passed', snapped('cart', 1))]);
    resetRun();
    await run(plugin(options), [resultOf('Home renders', 'passed')]);

    const [build, ...others] = fake.snapBuilds();
    expect(others).toEqual([]);
    expect(build).toMatchObject({ ciNonce: 'pipeline-7', shardTotal: null, jobStatus: 'pending' });
    expect(build?.shards.map((shard) => shard.screenshots?.length)).toEqual([1, 0]);
    expect(fake.requestsTo('snapCreateBuild').map(({ body }) => body)).toEqual([
      expect.not.objectContaining({ shard: expect.anything() as unknown }),
      expect.not.objectContaining({ shard: expect.anything() as unknown }),
    ]);
    expect(snapLines()).toEqual([
      `info: Sent 1 screenshot to the Snap build #1 (1 new file), which waits for "probara snap finalize": ${fake.baseUrl}/projects/SHOP/snap/${fake.snapBuilds()[0]?.ulid ?? ''}`,
    ]);
  });

  it('joins the build of a nonce that was set, without the snap option too', async () => {
    const events = plugin();
    Object.assign(reporterEnv(events), { PROBARA_SNAP_NONCE: 'nightly-7' });
    await run(events, [resultOf('Cart adds an item', 'passed', snapped('cart', 1))]);

    expect(fake.snapBuilds()).toMatchObject([
      { ciNonce: 'nightly-7', shardTotal: null, jobStatus: 'pending' },
    ]);
  });

  it('sends the base branch and the pull request of the options over their variables', async () => {
    const events = plugin({ snapPullRequest: 50 });
    Object.assign(reporterEnv(events), {
      PROBARA_SNAP_BASE_BRANCH: 'develop',
      PROBARA_SNAP_PULL_REQUEST: '40',
    });
    await run(events, [resultOf('Cart adds an item', 'passed', snapped('cart', 1))]);

    expect(fake.requestsTo('snapCreateBuild')[0]?.body).toMatchObject({
      baseBranch: 'develop',
      pullRequestNumber: 50,
    });
  });

  it('sends what the build is and how the tests of the machine went', async () => {
    const events = plugin({ snapMode: 'monitoring', snapSubset: true, snapReferenceBranch: 'v1' });
    await run(events, [resultOf('Cart adds an item', 'passed', snapped('cart', 1))], undefined, {
      totalFailed: 1,
      totalDuration: 1500,
      startedTestsAt: '2026-09-21T00:00:00.000Z',
    });

    expect(fake.snapBuilds()).toMatchObject([
      {
        options: { mode: 'monitoring', subset: true, referenceBranch: 'v1' },
        shards: [
          {
            testReport: {
              status: 'failed',
              startedAt: Date.parse('2026-09-21T00:00:00.000Z'),
              durationMs: 1500,
            },
          },
        ],
      },
    ]);
  });

  it('warns when a part of the tests took no screenshot, since it sends no build without snapAllowEmpty', async () => {
    const part = [resultOf('Cart adds an item', 'passed')];
    await run(plugin({ snapSubset: true }), part);
    expect(fake.snapBuilds()).toEqual([]);
    expect(snapLines()).toEqual([
      expect.stringMatching(/^warn: .*no Snap build.*snapAllowEmpty: true/),
    ]);

    resetRun();
    await run(plugin({ snapSubset: true, snapAllowEmpty: true }), part);
    expect(fake.snapBuilds()).toMatchObject([{ options: { subset: true }, screenshots: [] }]);
  });

  it('reports a run Cypress could not finish as failed', async () => {
    const events = plugin();
    await run(events, [resultOf('Cart adds an item', 'passed', snapped('cart', 1))], undefined, {
      status: 'failed',
      failures: 1,
      message: 'Could not find Cypress',
    });
    expect(fake.snapBuilds()[0]?.shards[0]?.testReport).toEqual({ status: 'failed' });
  });

  it('sends a skipped build for a run that takes no screenshot', async () => {
    await run(plugin({ snapSkipped: true }), []);
    expect(fake.snapBuilds()).toMatchObject([{ options: { skipped: true } }]);
  });

  it('takes the nonce the CI gives, or PROBARA_SNAP_NONCE, when snap is on', async () => {
    const ci = plugin({ snap: true });
    Object.assign(reporterEnv(ci), { GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' });
    await run(ci, [resultOf('Cart adds an item', 'passed', snapped('cart', 1))]);
    resetRun();
    const named = plugin();
    Object.assign(reporterEnv(named), { PROBARA_SNAP: 'true', PROBARA_SNAP_NONCE: 'nightly-7' });
    await run(named, [resultOf('Cart adds an item', 'passed', snapped('cart', 2))]);

    expect(fake.snapBuilds().map((build) => [build.ciNonce, build.shardTotal])).toEqual([
      ['4521', null],
      ['nightly-7', null],
    ]);
  });

  it('sends no build when snap is on and nothing names the nonce, and says how to set one', async () => {
    await run(plugin({ snap: true }), [
      resultOf('Cart adds an item', 'passed', snapped('cart', 1)),
    ]);

    expect(fake.requests.filter(({ route }) => route.startsWith('snap'))).toEqual([]);
    expect(snapLines()).toEqual([
      'error: Could not send the Snap screenshots: a run split across machines needs a nonce its machines share, and this CI gives none: set one (PROBARA_SNAP_NONCE in a reporter) to the same value on every machine',
    ]);
  });

  it('joins the build of the run from a machine of a parallel run without the snap option, and warns once', async () => {
    const events = plugin();
    Object.assign(reporterEnv(events), { GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' });
    await run(events, [resultOf('Cart adds an item', 'passed', snapped('cart', 1))], {
      browser: { name: 'electron' },
      parallel: true,
    });

    expect(
      fake.snapBuilds().map((build) => [build.ciNonce, build.shardTotal, build.jobStatus]),
    ).toEqual([['4521', null, 'pending']]);
    expect(snapLines()).toEqual([
      'warn: This parallel run sends Probara Snap screenshots without the snap option: set snap: true (PROBARA_SNAP=true) on every machine, or "probara snap finalize" finds no build when no machine takes a screenshot',
      `info: Sent 1 screenshot to the Snap build #1 (1 new file), which waits for "probara snap finalize": ${fake.baseUrl}/projects/SHOP/snap/${fake.snapBuilds()[0]?.ulid ?? ''}`,
    ]);
  });

  it('sends and logs nothing of Snap from a machine of a parallel run that took no screenshot, without the snap option', async () => {
    await run(plugin(), [resultOf('Cart adds an item', 'passed')], {
      browser: { name: 'electron' },
      parallel: true,
    });

    expect(fake.requests.filter(({ route }) => route.startsWith('snap'))).toEqual([]);
    expect(lines.filter((line) => /snap/i.test(line))).toEqual([]);
  });

  describe('with snapFailOnUploadFailure', () => {
    const options = { snapFailOnUploadFailure: true };
    const taken = () => [resultOf('Cart pays', 'passed', snapped('cart', 1))];
    const failure = 'The run fails because its Snap screenshots were not sent';
    const withToken = (token: string, given: Record<string, unknown>) => {
      const events = plugin(given);
      reporterEnv(events).PROBARA_API_TOKEN = token;
      return events;
    };

    it('rejects after:run when the screenshots were refused, and only with the option', async () => {
      await run(withToken('prb_wrong', {}), taken());
      resetRun();
      await run(plugin(options), taken());
      resetRun();
      await expect(run(withToken('prb_wrong', options), taken())).rejects.toThrow(failure);
      expect(existsSync(DIR)).toBe(false);
    });

    it('objects to probara run excusing the run, before it says what quarantine decided', async () => {
      const file = join(scratch, 'verdicts.jsonl');
      const events = plugin(options);
      const env = reporterEnv(events);
      env.PROBARA_RUN_VERDICT_FILE = file;
      fake.fail('snapCreateBuild', { status: 422 });
      const results = [resultOf('Cart pays', 'failed', snapped('cart', 1))];
      const ended = { totalDuration: 1, totalFailed: 1 };
      await expect(run(events, results, undefined, ended)).rejects.toThrow(failure);
      const verdicts = readRunVerdicts(file) ?? [];
      expect(verdicts).toHaveLength(2);
      expect(verdicts[0]).toMatchObject({ status: 'snap_failed' });
    });

    it('rejects without a token, and on a Snap option that cannot be used', async () => {
      await expect(run(withToken('', options), taken())).rejects.toThrow(failure);
      resetRun();
      await expect(run(plugin({ ...options, snapMode: 'x' }), taken())).rejects.toThrow(
        'snapMode must be ci or monitoring',
      );
    });

    it('never rejects without a screenshot, with snap: false or on an option of another feature', async () => {
      await run(withToken('', options), []);
      resetRun();
      await run(plugin({ ...options, snapMode: 'x' }), []);
      resetRun();
      await run(withToken('prb_wrong', { ...options, snap: false }), taken());
      resetRun();
      await run(plugin({ ...options, captureOutput: 'x' }), taken());
      expect(fake.snapBuilds()).toHaveLength(1);
    });

    it('leaves the exit code to the reporter where it listens for the exit, and keeps the summary of Cypress', async () => {
      const failed = `${DIR}.failed`;
      const events = withToken('prb_wrong', options);
      events.config.version = '16.1.1';
      const code = (given: number) => {
        const exits: number[] = [];
        const listeners: ((code: number) => void)[] = [];
        failOnExit(DIR, {
          on: (_event, listener) => listeners.push(listener),
          exit: (exit) => exits.push(exit),
        });
        listeners[0]?.(given);
        return exits;
      };
      probaraNodeEvents(events.on, events.config);
      failOnExit(DIR, { on: () => undefined, exit: () => undefined });
      await run(events, taken());
      expect(lines.at(-1)).toContain(failure);
      expect(existsSync(DIR)).toBe(false);
      expect(code(0)).toEqual([1]);
      expect(existsSync(failed)).toBe(false);
      expect(code(0)).toEqual([]);
      writeFileSync(failed, '');
      expect(code(2)).toEqual([]);
    });

    it('never rejects in cypress open', async () => {
      const events = plugin({ ...options, snapMode: 'x' }, { isInteractive: true });
      await expect(run(events, taken())).resolves.toBeUndefined();
    });
  });

  it('saves the screenshots in the output folder instead of sending them, without a token', async () => {
    const folder = join(scratch, 'saved');
    const events = plugin({ snapOutput: folder });
    reporterEnv(events).PROBARA_API_TOKEN = '';
    await run(events, [resultOf('Cart pays', 'passed', snapped('cart', 1))]);
    const [own = ''] = readdirSync(folder);
    expect(readdirSync(join(folder, own))).toEqual([
      'build.probara.json',
      expect.stringMatching(/^cart-.*\.png$/),
      expect.stringMatching(/^cart-.*\.png\.probara\.json$/),
    ]);
    expect(fake.requests).toEqual([]);
  });

  it('sends the whole build of a run that took no screenshot with snapAllowEmpty', async () => {
    await run(plugin({ snapAllowEmpty: true }), []);
    expect(fake.snapBuilds()).toMatchObject([{ jobStatus: 'progress', screenshots: [] }]);
  });

  it('sends no build from cypress open, with the snap option too', async () => {
    const events = plugin({ snap: true, snapNonce: 'pipeline-7' }, { isInteractive: true });
    await run(events, [resultOf('Cart adds an item', 'passed', snapped('cart', 1))]);

    expect(fake.requests.filter(({ route }) => route.startsWith('snap'))).toEqual([]);
  });

  it('turns reporting off on a snap option that is no boolean, naming it', async () => {
    await run(plugin({ snap: 'yes' }), [
      resultOf('Cart adds an item', 'passed', snapped('cart', 1)),
    ]);

    expect(fake.requests).toEqual([]);
    expect(lines.filter((line) => line.startsWith('error:'))).toEqual([
      'error: Probara reporting is off: snap must be true or false',
    ]);
  });

  it('tells the browser to capture in cypress run, and not in cypress open', () => {
    const headless = plugin();
    probaraNodeEvents(headless.on, headless.config);
    expect(headless.config.expose?.probara).toMatchObject({ snap: true });

    resetRun();
    const interactive = plugin({}, { isInteractive: true });
    probaraNodeEvents(interactive.on, interactive.config);
    expect(interactive.config.expose?.probara).toMatchObject({ snap: false });
  });

  it('sends the screenshots of cy.screenshot with snapScreenshots, those of the last attempt, and every failure with its test', async () => {
    const png = (seed: number) =>
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]);
    const folder = mkdtempSync(join(scratch, 'screenshots-'));
    const shoot = async (
      events: FakePlugin,
      name: string,
      seed: number,
      details: Record<string, unknown> = {},
    ) => {
      const path = join(folder, `${name}.png`);
      writeFileSync(path, png(seed));
      await events.emit('after:screenshot', { path, testFailure: false, ...details });
    };
    const events = plugin({ snapScreenshots: true, debug: true });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });
    await events.emit('before:spec', { relative: SPEC });
    await shoot(events, 'total', 1, { name: 'cart/total', testAttemptIndex: 0 });
    await shoot(events, 'total (attempt 2)', 2, { name: 'cart/total', testAttemptIndex: 1 });
    await shoot(events, 'Cart -- pays', 3);
    await shoot(events, 'Cart -- pays (failed)', 4, { testFailure: true });
    const failed = { name: 'pays.png', path: join(folder, 'Cart -- pays (failed).png') };
    writeJson(DIR, resultsFile(SPEC), {
      spec: SPEC,
      results: [resultOf('Cart pays', 'failed', [failed])],
      ignored: 0,
    });
    await events.emit('after:spec', { relative: SPEC }, { stats: { tests: 1, failures: 1 } });
    await events.emit('after:run', { totalDuration: 1 });

    const sent = fake.snapBuilds()[0]?.screenshots ?? [];
    expect(sent).toMatchObject([
      { name: 'cypress/e2e/cart.cy.js cart/total', browser: 'electron' },
      { name: 'cypress/e2e/cart.cy.js Cart -- pays', browser: 'electron' },
      {
        name: 'cypress/e2e/cart.cy.js Cart -- pays (failed)',
        kind: 'failure',
        test: { titlePath: ['Cart pays'], file: SPEC, retry: 0 },
      },
    ]);
    expect(sent.map(({ sha256 }) => sha256)).toEqual(
      [2, 3, 4].map((seed) => createHash('sha256').update(png(seed)).digest('hex')),
    );
  });

  it('keeps the capture out of the screenshots of failures, which stay attachments', async () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });
    await events.emit('before:spec', { relative: SPEC });
    await events.emit('after:screenshot', {
      path: '/work/app/cypress/screenshots/cart.cy.js/probara-snap/7f1c.png',
      name: 'probara-snap/7f1c',
      testFailure: false,
    });
    await events.emit('after:screenshot', {
      path: '/work/app/cypress/screenshots/cart.cy.js/Cart -- adds an item (failed).png',
      testFailure: true,
    });

    const kept = JSON.parse(readFileSync(join(DIR, screenshotsFile(SPEC)), 'utf8')) as {
      path: string;
    }[];
    expect(kept.map((shot) => shot.path)).toEqual([
      '/work/app/cypress/screenshots/cart.cy.js/Cart -- adds an item (failed).png',
    ]);
  });
});
