import { existsSync } from 'node:fs';
import type { Logger } from '@probara/core';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CAPTURES_DIR_VARIABLE, writeCaptures } from './captures-dir.js';
import ProbaraTestRunnerReporter, {
  type ProbaraTestRunnerReporterOptions,
} from './test-runner-reporter.js';
import { probaraTestRunner } from './test-runner.js';

const TOKEN = 'prb_test_T0KEN_must_never_leak_42';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

let fake: FakeProbara;
const lines: string[] = [];
const say = (message: string) => lines.push(message);
const logger: Logger = { debug: () => undefined, info: say, warn: say, error: say };

beforeEach(async () => {
  lines.length = 0;
  fake = await startFakeProbara({ token: TOKEN });
});

afterEach(async () => {
  await fake.close();
  Reflect.deleteProperty(process.env, CAPTURES_DIR_VARIABLE);
});

function reporterOf(config = {}, options: ProbaraTestRunnerReporterOptions = {}) {
  return new ProbaraTestRunnerReporter(config, {
    apiToken: TOKEN,
    projectId: 'SHOP',
    baseUrl: fake.baseUrl,
    source: { commit: 'a'.repeat(40), branch: 'main' },
    env: {},
    logger,
    ...options,
  });
}

function capture(id: string, name = id, more = {}): string {
  const dir = process.env[CAPTURES_DIR_VARIABLE] ?? '';
  const description = { name, captureIndex: 0, browser: 'chromium', ...more };
  writeCaptures(dir, [id, 'chromium'], {
    file: 'stories/button.stories.js',
    titlePath: ['Button', id],
    attachments: [
      {
        name: '_probara_snap',
        contentType: 'application/vnd.probara.snap+json',
        body: Buffer.from(JSON.stringify(description)),
      },
      { name: '_probara_snap', contentType: 'application/vnd.probara.snap+png', body: PNG },
    ],
  });
  return dir;
}

describe('the reporter of the test runner', () => {
  it('uploads what the workers captured, once per story however often it was retried, and removes it', async () => {
    const reporter = reporterOf();
    capture('button--primary');
    capture('button--primary');
    const dir = capture('button--wide');

    await reporter.onRunComplete();

    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([
      { name: 'button--primary', browser: 'chromium' },
      { name: 'button--wide' },
    ]);
    expect(existsSync(dir)).toBe(false);
  });

  it('keeps what only an earlier visit took, and the failure of each visit, with its attempt', async () => {
    const reporter = reporterOf();
    capture('button--menu', 'button--menu/open');
    capture('button--menu', 'button--menu (failed)', { kind: 'failure' });
    capture('button--menu', 'button--menu (failed)', { kind: 'failure' });
    capture('button--menu');

    await reporter.onRunComplete();

    const test = (retry: number) => ({ retry, retries: 3 });
    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([
      { name: 'button--menu/open', test: test(0) },
      { name: 'button--menu (failed)', kind: 'failure', test: test(1) },
      { name: 'button--menu (failed)', kind: 'failure', test: test(2) },
      { name: 'button--menu', test: test(3) },
    ]);
  });

  it('sends each shard of a run, also one without stories to capture', async () => {
    for (const shardIndex of [1, 2]) {
      const reporter = reporterOf(
        { shard: { shardIndex, shardCount: 2 } },
        { snapNonce: 'run-1', snapBuildName: 'ui' },
      );
      if (shardIndex === 1) capture('button--primary');
      await reporter.onRunComplete();
    }

    expect(fake.snapBuilds()).toMatchObject([{ name: 'ui', jobStatus: 'progress' }]);
    expect(fake.requestsTo('snapFinalizeShard')).toHaveLength(2);
  });

  it('sends what the build is and how the stories went', async () => {
    const reporter = reporterOf(
      {},
      { snapMode: 'monitoring', snapReferenceBranch: 'v1', env: { PROBARA_SNAP_SUBSET: 'true' } },
    );
    capture('button--primary');
    await reporter.onRunComplete(new Set(), { success: false, startTime: 1_790_000_000_000 });

    expect(fake.snapBuilds()).toMatchObject([
      {
        options: { mode: 'monitoring', subset: true, referenceBranch: 'v1' },
        shards: [{ testReport: { status: 'failed', startedAt: 1_790_000_000_000 } }],
      },
    ]);
  });

  it('sends a skipped build for a run without captures', async () => {
    await reporterOf({}, { snapSkipped: true }).onRunComplete();
    expect(fake.snapBuilds()).toMatchObject([{ options: { skipped: true } }]);
  });

  it.each([
    [{ onlyChanged: true }, true],
    [{ changedSince: 'main' }, true],
    [{ onlyFailures: true }, true],
    [{ testNamePattern: 'button' }, false],
    [{}, false],
  ])('takes %o for a subset: %s', async (config, subset) => {
    const reporter = reporterOf(config);
    capture('button--primary');
    await reporter.onRunComplete();
    expect(fake.snapBuilds()[0]?.options.subset).toBe(subset);
  });

  it('captures nothing while the run watches', async () => {
    const reporter = reporterOf({ watchAll: true });
    expect(process.env[CAPTURES_DIR_VARIABLE]).toBe('');

    await reporter.onRunComplete();

    expect(fake.requests).toEqual([]);
  });

  it('gives Jest the failure of an upload that must work, and none otherwise', async () => {
    const options = { snapFailOnUploadFailure: true };
    const errorOf = async (given: ProbaraTestRunnerReporterOptions) => {
      const reporter = reporterOf({}, given);
      capture('button--primary');
      await reporter.onRunComplete();
      return reporter.getLastError();
    };
    expect(await errorOf(options)).toBeUndefined();
    expect(await errorOf({ apiToken: 'prb_wrong' })).toBeUndefined();
    for (const wrong of [{ apiToken: 'prb_wrong' }, { apiToken: '' }, { snapMode: 'x' as 'ci' }]) {
      expect((await errorOf({ ...options, ...wrong }))?.message).toContain(
        'The run fails because its Snap screenshots were not sent',
      );
    }
    expect(await errorOf({ ...options, apiToken: '', enabled: false })).toBeUndefined();
    const off = { ...options, apiToken: 'prb_wrong', snap: false };
    expect(await errorOf(off)).toBeUndefined();
    const none = reporterOf({}, { ...options, snapMode: 'x' as 'ci' });
    await none.onRunComplete();
    expect(none.getLastError()).toBeUndefined();
  });

  it('logs a wrong setting or a refused upload, and never throws into Jest', async () => {
    const wrong = reporterOf({}, { snapPullRequest: 'x' as unknown as number });
    capture('button--primary');
    await expect(wrong.onRunComplete()).resolves.toBeUndefined();
    const refused = reporterOf({}, { apiToken: 'prb_wrong' });
    capture('button--primary');
    await expect(refused.onRunComplete()).resolves.toBeUndefined();

    expect(lines.join('\n')).toContain('snapPullRequest must be the number of a pull request');
    expect(lines.join('\n')).toContain('Could not send the Snap screenshots');
    expect(lines.join('\n')).not.toContain('prb_wrong');
    expect(fake.snapBuilds()).toEqual([]);
  });
});

describe('the hooks of the test runner', () => {
  const page = {
    evaluate: () => {
      throw new Error('the page is not to be touched');
    },
  };
  const story = { id: 'button--primary', title: 'Button', name: 'Primary' };

  it('leave the page alone without the reporter, and add nothing to the failure of a story', async () => {
    const hooks = probaraTestRunner();
    await expect(hooks.preVisit(page, story)).resolves.toBeUndefined();
    await expect(hooks.postVisit(page, story)).resolves.toBeUndefined();

    const reporter = reporterOf();
    await expect(hooks.postVisit(page, { ...story, hasFailure: true })).resolves.toBeUndefined();
    await reporter.onRunComplete();
  });

  it('refuse a wrong default when the config loads', () => {
    const wrong = { parameters: { theme: 'dark' } } as never;
    expect(() => probaraTestRunner(wrong)).toThrow('"theme" is no option');
  });
});
