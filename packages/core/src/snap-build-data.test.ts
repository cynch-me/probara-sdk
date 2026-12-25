import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { CreateSnapBuildRequest, FinalizeSnapShardRequest } from './api.js';
import { sha256Of, uploadSnapScreenshots, type UploadSnapOptions } from './snap.js';

const BASE_URL = 'https://app.probara.test';
const HEAD = 'b'.repeat(40);
const MERGE = 'c'.repeat(40);
const CONNECTION = {
  PROBARA_API_TOKEN: 'probara_live_S3CRETtoken',
  PROBARA_PROJECT: 'SHOP',
  PROBARA_BASE_URL: BASE_URL,
};
const LOCAL = { ...CONNECTION, PROBARA_COMMIT: HEAD, PROBARA_BRANCH: 'feature' };

const scratch = mkdtempSync(join(tmpdir(), 'probara-core-snap-data-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const home = { name: 'home', body: png };

const settingsOf = (stored: string | null, effective = 'main') => ({
  defaultBaseBranch: stored,
  autoApprovedBranches: null,
  autoApprovalEnabled: true,
  effective: { defaultBaseBranch: effective, autoApprovedBranches: effective },
});

let projects = 0;

/** A Snap API in memory; `create` and `settings` are its answers when a test scripts them. */
function setup(
  options: Partial<UploadSnapOptions> = {},
  { create, settings }: { create?: [number, unknown]; settings?: [number, unknown] } = {},
) {
  projects += 1;
  const project = `SHOP${projects}`;
  const requests: { method: string; path: string; body: unknown }[] = [];
  const lines: string[] = [];
  const line = (level: string) => (message: string) => void lines.push(`${level}: ${message}`);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const build = { ulid: 'B1', number: 4, name: 'default', jobStatus: 'pending', url: 'https://b' };
  const fetchImpl: typeof fetch = (input, init = {}) => {
    const path = (input as string).replace(`${BASE_URL}/api/v1/projects/${project}/snap/`, '');
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method: init.method ?? 'GET', path, body });
    if (path === 'settings') {
      return Promise.resolve(json(...(settings ?? [200, settingsOf(null)])));
    }
    if (path.includes('/files/')) {
      return Promise.resolve(json(200, { sha256: path.slice(-64), stored: true }));
    }
    if (path === 'builds') {
      const { files, skipped } = body as CreateSnapBuildRequest;
      const answer = {
        build,
        shardUlid: skipped === true ? null : 'S1',
        missingFiles: files.map(({ sha256 }) => sha256),
      };
      return Promise.resolve(json(...(create ?? [201, answer])));
    }
    return Promise.resolve(json(200, { ...build, jobStatus: 'progress' }));
  };
  const upload = (screenshots: UploadSnapOptions['screenshots'] = [home], extra = {}) =>
    uploadSnapScreenshots({
      env: LOCAL,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
      logger: {
        debug: line('debug'),
        info: line('info'),
        warn: line('warn'),
        error: line('error'),
      },
      cwd: scratch,
      projectId: project,
      ...options,
      ...extra,
      screenshots,
    });
  const created = () =>
    requests.find(({ path, method }) => path === 'builds' && method === 'POST')?.body as
      CreateSnapBuildRequest | undefined;
  const finalized = () =>
    requests.find(({ path }) => path.endsWith(':finalize'))?.body as
      FinalizeSnapShardRequest | undefined;
  const reads = () => requests.filter(({ path }) => path === 'settings').length;
  return { upload, requests, lines, created, finalized, reads };
}

let events = 0;
function gitHub(name: string, payload: unknown, extra: Record<string, string> = {}) {
  events += 1;
  const path = join(scratch, `event-${events}.json`);
  writeFileSync(path, JSON.stringify(payload));
  return {
    ...CONNECTION,
    GITHUB_ACTIONS: 'true',
    GITHUB_EVENT_NAME: name,
    GITHUB_EVENT_PATH: path,
    GITHUB_RUN_ID: '9876',
    GITHUB_RUN_ATTEMPT: '2',
    ...extra,
  };
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Ada Lovelace',
      GIT_AUTHOR_EMAIL: 'ada@probara.test',
      GIT_COMMITTER_NAME: 'Probara',
      GIT_COMMITTER_EMAIL: 'snap@probara.test',
    },
  }).trim();
}

const repo = join(scratch, 'checkout');
execFileSync('git', ['init', '--quiet', '--initial-branch=main', repo]);
const commit = (message: string) => {
  gitIn(repo, 'commit', '--quiet', '--allow-empty', '-m', message);
  return gitIn(repo, 'rev-parse', 'HEAD');
};
const root = commit('root');
gitIn(repo, 'checkout', '--quiet', '-b', 'develop');
const developed = commit('develop');
gitIn(repo, 'checkout', '--quiet', '-b', 'feature');
const feature = commit('Add the cart\n\nWith its totals.');
const inRepo = { cwd: repo, env: { ...LOCAL, PROBARA_COMMIT: feature } };

describe('what a Snap build says of its commit and its CI run', () => {
  it('sends the merge commit GitHub built, the head of its pull request, the run and its attempt', async () => {
    const { upload, created } = setup({
      env: gitHub(
        'pull_request',
        { pull_request: { number: 17, head: { sha: HEAD }, base: { ref: 'main' } } },
        { GITHUB_SHA: MERGE, GITHUB_HEAD_REF: 'feature', GITHUB_BASE_REF: 'main' },
      ),
      shard: { index: 1, total: 3 },
    });

    await expect(upload()).resolves.toMatchObject({ status: 'uploaded' });

    expect(created()).toMatchObject({
      commit: MERGE,
      headCommit: HEAD,
      ciProvider: 'github-actions',
      ciRunId: '9876',
      ciRunAttempt: 2,
      ciNonce: '9876-2',
      shard: { index: 1, total: 3 },
    });
  });

  it('gives a nonce per attempt and the same run id, so a re-run of the failed shards finds the others', async () => {
    const attempt = async (number: string) => {
      const { upload, created } = setup({
        env: gitHub(
          'push',
          {},
          {
            GITHUB_SHA: HEAD,
            GITHUB_REF_NAME: 'feature',
            GITHUB_RUN_ATTEMPT: number,
          },
        ),
        shard: { index: 0, total: 2 },
      });
      await upload();
      return created();
    };
    const [first, second] = [await attempt('1'), await attempt('2')];

    expect(first).toMatchObject({ ciRunId: '9876', ciRunAttempt: 1, ciNonce: '9876-1' });
    expect(second).toMatchObject({ ciRunId: '9876', ciRunAttempt: 2, ciNonce: '9876-2' });
    expect([first?.commit, first?.shard?.total]).toEqual([second?.commit, second?.shard?.total]);
  });

  it('sends one commit when a merge is not what was built, or a commit was set', async () => {
    const target = setup({
      env: gitHub(
        'pull_request_target',
        { pull_request: { number: 17, head: { sha: HEAD }, base: { ref: 'main' } } },
        { GITHUB_SHA: MERGE, GITHUB_REF_NAME: 'main' },
      ),
    });
    const set = setup({
      env: gitHub(
        'pull_request',
        { pull_request: { number: 17, head: { sha: HEAD }, base: { ref: 'main' } } },
        { GITHUB_SHA: MERGE, GITHUB_HEAD_REF: 'feature' },
      ),
      commit: 'd'.repeat(40),
    });
    await target.upload();
    await set.upload();

    expect(target.created()?.commit).toBe(HEAD);
    expect(target.created()).not.toHaveProperty('headCommit');
    expect(set.created()?.commit).toBe('d'.repeat(40));
    expect(set.created()).not.toHaveProperty('headCommit');
  });

  it('takes the title and the author of the commit from the event of the CI, else from git', async () => {
    const pushed = setup({
      env: gitHub(
        'push',
        { head_commit: { id: HEAD, message: 'Fix the total\n\nMore', author: { name: 'Grace' } } },
        { GITHUB_SHA: HEAD, GITHUB_REF_NAME: 'feature' },
      ),
    });
    const merged = setup({
      env: {
        ...CONNECTION,
        GITLAB_CI: 'true',
        CI_COMMIT_SHA: HEAD,
        CI_COMMIT_REF_NAME: 'feature',
        CI_COMMIT_TITLE: 'Fix the total',
        CI_COMMIT_AUTHOR: 'Grace Hopper <grace@probara.test>',
        CI_PIPELINE_ID: '4521',
      },
    });
    const local = setup(inRepo);
    const unknown = setup();
    for (const { upload } of [pushed, merged, local, unknown]) await upload();

    expect(pushed.created()?.commitDetails).toEqual({
      title: 'Fix the total',
      authorName: 'Grace',
    });
    expect(merged.created()).toMatchObject({
      commitDetails: { title: 'Fix the total', authorName: 'Grace Hopper' },
      ciRunId: '4521',
    });
    expect(local.created()?.commitDetails).toEqual({
      title: 'Add the cart',
      authorName: 'Ada Lovelace',
    });
    expect(unknown.created()).not.toHaveProperty('commitDetails');
  });

  it('sends the pull requests of a merge queue run, or the ones that were set', async () => {
    const env = gitHub(
      'merge_group',
      {},
      { GITHUB_SHA: HEAD, GITHUB_REF_NAME: `gh-readonly-queue/main/pr-42-${MERGE}` },
    );
    const detected = setup({ env });
    const chosen = setup({ env: { ...env, PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS: '41,42' } });
    await detected.upload();
    await chosen.upload();

    expect(detected.created()).toMatchObject({
      mergeQueuePullRequestNumbers: [42],
      pullRequestNumber: 42,
      baseBranch: 'main',
    });
    expect(chosen.created()?.mergeQueuePullRequestNumbers).toEqual([41, 42]);
  });
});

describe('the options of a Snap build', () => {
  it('sends the mode, the subset and what to compare with, and none of them by default', async () => {
    const chosen = setup({ mode: 'monitoring', subset: true, referenceBranch: 'release' });
    const plain = setup();
    await chosen.upload();
    await plain.upload();

    expect(chosen.created()).toMatchObject({
      mode: 'monitoring',
      subset: true,
      referenceBranch: 'release',
    });
    for (const field of ['mode', 'subset', 'skipped', 'referenceBranch', 'referenceCommit']) {
      expect(plain.created()).not.toHaveProperty(field);
    }
  });

  it('sends a subset without screenshots: the part of the tests that ran took none', async () => {
    const { upload, finalized } = setup({ subset: true });
    await expect(upload([])).resolves.toMatchObject({ status: 'uploaded', screenshots: 0 });
    expect(finalized()).toEqual({ screenshots: [] });
  });

  it('refuses a value that cannot be used before any request', async () => {
    const { upload, requests } = setup({ referenceCommit: 'abc' });
    await expect(upload()).resolves.toMatchObject({
      status: 'failed',
      error: { message: 'referenceCommit must be a full 40-character SHA' },
    });
    expect(requests).toEqual([]);
  });

  it('sends the report of the tests of the shard with its screenshots, or without any', async () => {
    const testReport = {
      status: 'failed',
      startedAt: 1_790_000_000_000,
      durationMs: 1500,
    } as const;
    const { upload, finalized } = setup({ testReport });
    const empty = setup({ testReport, shard: { index: 0, total: 2 }, nonce: 'n' });
    await upload();
    await empty.upload([]);

    expect(finalized()?.testReport).toEqual(testReport);
    expect(empty.finalized()).toEqual({ screenshots: [], testReport });
  });

  it('leaves out of the report a time Probara would refuse', async () => {
    const { upload, finalized } = setup({
      testReport: { status: 'passed', startedAt: Number.NaN, durationMs: 12.6 },
    });
    await upload();
    expect(finalized()?.testReport).toEqual({ status: 'passed', durationMs: 13 });
  });

  it('sends the names a screenshot is compared with', async () => {
    const { upload, finalized, lines } = setup();
    await upload([
      { ...home, baseName: 'old-home' },
      { name: 'cart', body: png, baseName: ['cart', ' ', 'cart', 'basket'] },
      { name: 'plain', body: png, baseName: [] },
    ]);

    const [first, second, third] = finalized()?.screenshots ?? [];
    expect(first?.baseName).toBe('old-home');
    expect(second?.baseName).toEqual(['cart', 'basket']);
    expect(third).not.toHaveProperty('baseName');
    expect(lines.filter((line) => line.startsWith('warn: ') && line.includes('baseName'))).toEqual(
      [],
    );
  });
});

describe('a skipped Snap build', () => {
  it('sends no file and no screenshot, and finalizes nothing', async () => {
    const { upload, requests, created, lines } = setup({ skipped: true });

    await expect(upload()).resolves.toMatchObject({
      status: 'skipped',
      screenshots: 0,
      files: 0,
      build: { number: 4 },
    });

    expect(created()).toMatchObject({ skipped: true, files: [] });
    expect(requests.map(({ path }) => path)).toEqual(['builds']);
    expect(lines).toContain('info: Skipped the Snap build #4: https://b');
  });

  it('is one build for every shard of the run', async () => {
    const { upload, created } = setup({
      skipped: true,
      nonce: 'n-1',
      shard: { index: 1, total: 2 },
    });
    await upload([]);
    expect(created()).toMatchObject({ skipped: true, ciNonce: 'n-1' });
    expect(created()).not.toHaveProperty('shard');
  });
});

describe('a refused join', () => {
  it('says which option the jobs of the build do not agree on, and what each sent', async () => {
    const refused = {
      error: {
        code: 'conflict',
        message: 'a build with this name and CI nonce exists with another subset',
        details: { field: 'subset', stored: false, requested: true },
      },
    };
    const { upload, lines } = setup({ subset: true, nonce: 'n' }, { create: [409, refused] });

    const summary = await upload();

    expect(summary).toMatchObject({ status: 'failed', error: { code: 'conflict', status: 409 } });
    expect(summary.error?.message).toBe(
      'the jobs of this build do not agree on the subset (PROBARA_SNAP_SUBSET): the first one sent false and this one true. Give every job the same value, or a build name of its own',
    );
    expect(lines.filter((line) => line.startsWith('error: '))).toHaveLength(1);
  });

  it('says what to do when the nonce names a build that is over', async () => {
    const refused = {
      error: {
        code: 'conflict',
        message: 'snap build is complete and takes no more uploads',
        details: { jobStatus: 'complete' },
      },
    };
    const { upload } = setup({ nonce: 'fixed' }, { create: [409, refused] });
    expect((await upload()).error?.message).toBe(
      'the build of the nonce "fixed" is complete and takes no more screenshots: a new run, or a new attempt of one, needs a nonce of its own',
    );
  });
});

describe('the base branch of a build nothing else names', () => {
  it('is the one of the Snap settings of the project, read once per run', async () => {
    const { upload, created, reads } = setup(inRepo, { settings: [200, settingsOf('develop')] });
    await upload();
    await upload([home], { buildName: 'mobile' });

    expect(created()?.parentCommits).toEqual([developed, root]);
    expect(created()).not.toHaveProperty('baseBranch');
    expect(reads()).toBe(1);
  });

  it('is not read when the build or its pull request names a branch, or compares with no history', async () => {
    const named = setup({ ...inRepo, baseBranch: 'develop' });
    const reference = setup({ ...inRepo, referenceBranch: 'develop' });
    const pinned = setup({ ...inRepo, referenceCommit: developed });
    const monitored = setup({ ...inRepo, mode: 'monitoring' });
    for (const { upload } of [named, reference, pinned, monitored]) await upload();

    expect([named, reference, pinned, monitored].map(({ reads }) => reads())).toEqual([0, 0, 0, 0]);
    expect(named.created()?.parentCommits).toEqual([developed, root]);
    expect(reference.created()?.parentCommits).toEqual([developed, root]);
    expect(reference.created()).not.toHaveProperty('baseBranch');
    expect(pinned.created()).toMatchObject({
      referenceCommit: developed,
      parentCommits: [developed, root],
    });
    expect(monitored.created()).not.toHaveProperty('parentCommits');
  });

  it.each([
    ['refused', [403, { error: { code: 'forbidden', message: 'no' } }]],
    ['unknown to an older Probara', [404, {}]],
    ['down', [503, {}]],
  ] as const)('falls back to the repository when the settings are %s', async (_name, answer) => {
    const { upload, created, lines } = setup(inRepo, { settings: [answer[0], answer[1]] });
    await expect(upload()).resolves.toMatchObject({ status: 'uploaded' });
    expect(created()?.parentCommits).toEqual([root]);
    expect(lines.filter((line) => /^(warn|error): /.test(line))).toEqual([]);
  });

  it('takes the default branch of Probara only when the repository names none', async () => {
    const bare = join(scratch, 'trunk');
    execFileSync('git', ['init', '--quiet', '--initial-branch=trunk', bare]);
    gitIn(bare, 'commit', '--quiet', '--allow-empty', '-m', 'first');
    const sha = gitIn(bare, 'rev-parse', 'HEAD');
    const { upload, created } = setup(
      { cwd: bare, env: { ...LOCAL, PROBARA_COMMIT: sha } },
      { settings: [200, settingsOf(null, 'trunk')] },
    );
    await upload();
    expect(created()?.parentCommits).toEqual([sha]);
  });
});

describe('a dry run', () => {
  it('answers what it would send, without a request', async () => {
    const { upload, requests, lines } = setup({ dryRun: true, subset: true });
    const summary = await upload();

    expect(summary).toMatchObject({ status: 'dry-run', screenshots: 1, files: 0 });
    expect(summary.dryRun?.build).toMatchObject({
      commit: HEAD,
      branch: 'feature',
      subset: true,
      files: [{ sha256: sha256Of(png) }],
    });
    expect(summary.dryRun?.screenshots).toMatchObject([{ name: 'home' }]);
    expect(requests).toEqual([]);
    expect(lines).toContain(
      `info: Dry run: 1 screenshot would go to the Snap build "default" of ${HEAD} on feature. Nothing was sent`,
    );
  });

  it('needs no token', async () => {
    const env = { PROBARA_COMMIT: HEAD, PROBARA_BRANCH: 'feature' };
    const { upload, requests } = setup({ dryRun: true, env });
    expect((await upload()).status).toBe('dry-run');
    expect(requests).toEqual([]);
  });
});
