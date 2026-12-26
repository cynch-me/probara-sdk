import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { CreateSnapBuildRequest } from './api.js';
import type { Logger } from './logger.js';
import { finalizeSnapBuildByNonce } from './snap-finalize.js';
import { uploadSnapScreenshots, type UploadSnapOptions } from './snap.js';
import { waitForSnapBuild } from './snap-wait.js';

const BASE_URL = 'https://app.probara.test';
const EXCHANGE = `${BASE_URL}/api/v1/snap/ci-tokens`;
const GITHUB = 'https://pipelines.actions.test/oidc?api-version=2';
const REQUEST_TOKEN = 'gh-request-S3CRET';
const MERGE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const BUILD = '01J9Z3K4M5N6P7Q8R9S0T1V2B1';
const SHARD = '01J9Z3K4M5N6P7Q8R9S0T1V2S1';
const START = Date.UTC(2026, 0, 1);

const scratch = mkdtempSync(join(tmpdir(), 'probara-core-snap-credentials-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function eventOf(headRepository: string | null): string {
  const path = join(scratch, `${(headRepository ?? 'deleted').replace('/', '-')}.json`);
  const payload = {
    repository: { default_branch: 'main' },
    pull_request: {
      number: 7,
      head: { sha: HEAD, repo: headRepository === null ? null : { full_name: headRepository } },
      base: { ref: 'main' },
    },
  };
  writeFileSync(path, JSON.stringify(payload));
  return path;
}

const PULL_REQUEST = {
  PROBARA_BASE_URL: BASE_URL,
  GITHUB_ACTIONS: 'true',
  GITHUB_EVENT_NAME: 'pull_request',
  GITHUB_EVENT_PATH: eventOf('acme/shop'),
  GITHUB_REPOSITORY: 'acme/shop',
  GITHUB_REF: 'refs/pull/7/merge',
  GITHUB_REF_NAME: '7/merge',
  GITHUB_HEAD_REF: 'feat/cart',
  GITHUB_BASE_REF: 'main',
  GITHUB_SHA: MERGE,
  GITHUB_RUN_ID: '9876',
  GITHUB_RUN_ATTEMPT: '2',
  GITHUB_JOB: 'visual',
};
const ID_TOKEN_PERMISSION = {
  ACTIONS_ID_TOKEN_REQUEST_URL: GITHUB,
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN,
};
const OIDC = { ...PULL_REQUEST, ...ID_TOKEN_PERMISSION };
const FORK = { ...PULL_REQUEST, GITHUB_EVENT_PATH: eventOf('octocat/shop') };
const PUSH = {
  ...OIDC,
  GITHUB_EVENT_NAME: 'push',
  GITHUB_EVENT_PATH: undefined,
  GITHUB_REF: 'refs/heads/feat/cart',
  GITHUB_REF_NAME: 'feat/cart',
  GITHUB_HEAD_REF: undefined,
  GITHUB_BASE_REF: undefined,
};

function json(status: number, payload: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function refusal(status: number, code: string, headers?: Record<string, string>): Response {
  return json(status, { error: { code, message: `${code} happened` } }, headers);
}

interface Recorded {
  method: string;
  url: string;
  bearer: string | null;
  body: unknown;
}

/** GitHub and Probara behind `fetch`: each exchange gives the next token, 10 minutes of the clock. */
function setup(env: Readonly<Record<string, string | undefined>>) {
  const requests: Recorded[] = [];
  const lines: string[] = [];
  const clock = { now: START, uploadMs: 0, ahead: 0 };
  const scripted: Record<'github' | 'exchange' | 'create', (Response | Error | undefined)[]> = {
    github: [],
    exchange: [],
    create: [],
  };
  const answered = (route: keyof typeof scripted) => {
    const next = scripted[route].shift();
    if (next instanceof Error) throw next;
    return next;
  };
  let issued = 0;
  const build = (jobStatus: string) => ({
    ulid: BUILD,
    number: 4,
    name: 'default',
    jobStatus,
    type: 'check',
    conclusion: 'no-changes',
    reviewStatus: null,
    screenshotCount: 1,
    url: `${BASE_URL}/projects/SHOP/snap/${BUILD}`,
  });
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    await Promise.resolve();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const authorization = new Headers(init.headers).get('authorization');
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({
      method: init.method ?? 'GET',
      url,
      bearer: authorization?.replace('Bearer ', '') ?? null,
      body,
    });
    if (url.startsWith(GITHUB)) {
      return answered('github') ?? json(200, { value: `id-token-S3CRET-${requests.length}` });
    }
    if (url.startsWith(EXCHANGE)) {
      const next = answered('exchange');
      if (next !== undefined) return next;
      issued += 1;
      return json(
        201,
        {
          token: `snap-token-S3CRET-${issued}`,
          expiresAt: clock.now + 600_000,
          projectCode: 'SHOP',
          branch: 'feat/found',
          pullRequestNumber: 12,
        },
        { date: new Date(clock.now).toUTCString() },
      );
    }
    if (url.endsWith('/snap/settings')) return refusal(404, 'not_found');
    const digest = /\/files\/([0-9a-f]{64})$/.exec(url)?.[1];
    if (digest !== undefined) {
      clock.now += clock.uploadMs;
      return json(200, { sha256: digest, stored: true });
    }
    if (url.endsWith('/snap/builds')) {
      const { files } = body as CreateSnapBuildRequest;
      return (
        answered('create') ??
        json(201, {
          build: build('pending'),
          shardUlid: SHARD,
          missingFiles: files.map(({ sha256 }) => sha256),
        })
      );
    }
    if (url.includes('/snap/builds?')) {
      return json(200, { items: [build('complete')], page: 1, pageSize: 1, total: 1 });
    }
    return json(200, build('progress'));
  };
  const logger: Logger = {
    debug: (message) => lines.push(`debug: ${message}`),
    info: (message) => lines.push(`info: ${message}`),
    warn: (message) => lines.push(`warn: ${message}`),
    error: (message) => lines.push(`error: ${message}`),
  };
  const seams = {
    env,
    fetch: fetchImpl,
    sleep: () => Promise.resolve(),
    random: () => 0,
    now: () => new Date(clock.now + clock.ahead),
    logger,
  };
  const upload = (options: Partial<UploadSnapOptions> = {}) =>
    uploadSnapScreenshots({
      ...seams,
      cwd: scratch,
      concurrency: 1,
      screenshots: [shot(1)],
      ...options,
    });
  const to = (part: string) => requests.filter(({ url }) => url.includes(part));
  const sent = () => to('/snap/builds')[0]?.body as CreateSnapBuildRequest;
  return { upload, seams, requests, to, sent, lines, scripted, clock };
}

function shot(seed: number) {
  const body = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]);
  return { name: `shot-${seed}`, body };
}

describe('the credentials of a Snap build', () => {
  describe('of an event that names no branch', () => {
    const path = join(scratch, 'deployment.json');
    writeFileSync(
      path,
      JSON.stringify({
        repository: { default_branch: 'main' },
        deployment: { sha: HEAD, environment: 'Preview' },
      }),
    );
    const DEPLOYED = {
      ...PUSH,
      GITHUB_EVENT_NAME: 'deployment_status',
      GITHUB_EVENT_PATH: path,
      GITHUB_REF: '',
      GITHUB_REF_NAME: '',
      GITHUB_SHA: HEAD,
    };

    const eventFile = (name: string, payload: unknown) => {
      const file = join(scratch, `${name}.json`);
      writeFileSync(file, JSON.stringify(payload));
      return file;
    };
    const TAGGED = { GITHUB_REF: 'refs/tags/v1', GITHUB_REF_NAME: 'v1', GITHUB_REF_TYPE: 'tag' };
    const repository = { default_branch: 'main' };
    const UNBRANCHED: [string, Record<string, string | undefined>][] = [
      ['the push of a tag', { ...PUSH, ...TAGGED }],
      ['a release', { ...PUSH, ...TAGGED, GITHUB_EVENT_NAME: 'release' }],
      ['the creation of a tag', { ...PUSH, ...TAGGED, GITHUB_EVENT_NAME: 'create' }],
      [
        'a dispatch with a commit and no ref',
        {
          ...PUSH,
          GITHUB_EVENT_NAME: 'repository_dispatch',
          GITHUB_REF_NAME: 'main',
          GITHUB_EVENT_PATH: eventFile('dispatch', {
            repository,
            client_payload: { git: { sha: HEAD } },
          }),
        },
      ],
      [
        'a deployment without an environment',
        {
          ...DEPLOYED,
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REF_NAME: 'main',
          GITHUB_EVENT_PATH: eventFile('unnamed', { repository, deployment: { sha: HEAD } }),
        },
      ],
    ];

    it.each(UNBRANCHED)('asks Probara for the branch of %s', async (_event, env) => {
      const asked = setup(env);
      expect(await asked.upload()).toMatchObject({ status: 'uploaded' });
      expect(asked.to(EXCHANGE)[0]?.body).not.toHaveProperty('branch');
      expect(asked.sent()).toMatchObject({ branch: 'feat/found', pullRequestNumber: 12 });

      const unresolved = setup(env);
      unresolved.scripted.exchange.push(refusal(422, 'snap_branch_unresolved'));
      expect((await unresolved.upload()).error?.message).toContain('set PROBARA_BRANCH');

      const withToken = setup({ ...env, PROBARA_API_TOKEN: 'app', PROBARA_PROJECT: 'SHOP' });
      expect((await withToken.upload()).error?.message).toBe(
        'the branch is not known: set PROBARA_BRANCH',
      );
      const dry = setup(env);
      expect((await dry.upload({ dryRun: true })).error?.message).toContain(
        'a dry run asks nothing',
      );
      expect([...withToken.requests, ...dry.requests]).toEqual([]);
    });

    it('signs a command that sends no build in for the branch Probara answers', async () => {
      const { seams, to } = setup(UNBRANCHED[0]?.[1] ?? {});
      const summary = await waitForSnapBuild({ ...seams, cwd: scratch });
      expect(summary.error).toBeUndefined();
      expect(to(EXCHANGE)[0]?.body).not.toHaveProperty('branch');
    });

    it('names the environment of a deployment as its branch, also of a commit of the default one', async () => {
      const onMain = { ...DEPLOYED, GITHUB_REF: 'refs/heads/main', GITHUB_REF_NAME: 'main' };
      const signedIn = setup(onMain);
      await signedIn.upload();
      expect(signedIn.to(EXCHANGE)[0]?.body).toMatchObject({
        commit: HEAD,
        branch: 'deployment/Preview',
      });

      const withToken = setup({ ...onMain, PROBARA_API_TOKEN: 'app', PROBARA_PROJECT: 'SHOP' });
      await withToken.upload();
      expect(withToken.sent()).toMatchObject({ commit: HEAD, branch: 'deployment/Preview' });
    });

    it('sends the pull request of a deployment only with an API token', async () => {
      const pull = {
        number: 8,
        state: 'open',
        head: { sha: HEAD, ref: 'feat/cart', repo: { full_name: 'acme/shop' } },
        base: { ref: 'main' },
      };
      const run = async (env: Record<string, string>) => {
        const made = setup({ ...DEPLOYED, ...env, GITHUB_TOKEN: 'github' });
        await made.upload({
          fetch: (input, init) =>
            (input as string).startsWith('https://api.github.com')
              ? Promise.resolve(json(200, [pull]))
              : made.seams.fetch(input, init),
        });
        return made;
      };

      const signedIn = await run({});
      expect(signedIn.to(EXCHANGE)[0]?.body).toMatchObject({ branch: 'deployment/Preview' });
      expect(signedIn.to(EXCHANGE)[0]?.body).not.toHaveProperty('pullRequestNumber');
      expect(signedIn.lines.join('\n')).toMatch(/info: .*pull request #8 .*PROBARA_API_TOKEN/);
      const withToken = await run({ PROBARA_API_TOKEN: 'app', PROBARA_PROJECT: 'SHOP' });
      expect(withToken.sent()).toMatchObject({
        branch: 'deployment/Preview',
        pullRequestNumber: 8,
        baseBranch: 'main',
      });
    });

    it('drops the pull request named for a deployment branch, and keeps the one of another branch', async () => {
      const named = async (env: Record<string, string> = {}) => {
        const { upload, to } = setup({ ...DEPLOYED, PROBARA_SNAP_PULL_REQUEST: '8', ...env });
        await upload();
        return to(EXCHANGE).map(({ body }) => body);
      };
      for (const env of [{}, { PROBARA_BRANCH: 'deployment/Preview' }]) {
        const [body, ...others] = await named(env);
        expect(others).toEqual([]);
        expect(body).toMatchObject({ branch: 'deployment/Preview' });
        expect(body).not.toHaveProperty('pullRequestNumber');
      }
      expect(await named({ PROBARA_BRANCH: 'feat/cart' })).toMatchObject([
        { branch: 'feat/cart', pullRequestNumber: 8 },
      ]);
    });

    it('renews the token with the branch Probara answered first', async () => {
      const { upload, to, clock } = setup(UNBRANCHED[0]?.[1] ?? {});
      clock.uploadMs = 100_000;
      await upload({ screenshots: Array.from({ length: 6 }, (_, index) => shot(index)) });

      const [first, renewal, ...others] = to('/github-oidc').map(({ body }) => body);
      expect(others).toEqual([]);
      expect(first).not.toHaveProperty('branch');
      expect(renewal).toMatchObject({ branch: 'feat/found' });
    });

    describe('of the pull request of a fork', () => {
      const pull = {
        number: 9,
        state: 'open',
        head: {
          sha: HEAD,
          ref: 'main',
          repo: { full_name: 'octocat/shop', owner: { login: 'octocat' } },
        },
      };
      const ofFork = (env: Record<string, string | undefined>) => {
        const run = setup({ ...env, GITHUB_TOKEN: 'github' });
        const fetchImpl: typeof fetch = (input, init) =>
          (input as string).startsWith('https://api.github.com')
            ? Promise.resolve(json(200, [pull]))
            : run.seams.fetch(input, init);
        return { ...run, upload: () => run.upload({ fetch: fetchImpl }) };
      };
      const withToken = { PROBARA_API_TOKEN: 'app', PROBARA_PROJECT: 'SHOP' };

      it('sends a deployment without the pull request where the job signs in, and says so', async () => {
        const signedIn = ofFork(DEPLOYED);
        expect(await signedIn.upload()).toMatchObject({ status: 'uploaded' });
        expect(signedIn.to(EXCHANGE)[0]?.body).toMatchObject({ branch: 'deployment/Preview' });
        expect(signedIn.to(EXCHANGE)[0]?.body).not.toHaveProperty('pullRequestNumber');
        expect(signedIn.lines.join('\n')).toMatch(
          /info: .*pull request #9 .*fork.*PROBARA_API_TOKEN/,
        );

        const named = ofFork({ ...DEPLOYED, ...withToken });
        await named.upload();
        expect(named.sent()).toMatchObject({ branch: 'deployment/Preview', pullRequestNumber: 9 });
      });

      it('says why another event cannot send its build, before any request to Probara', async () => {
        const dispatched = UNBRANCHED.find(([event]) => event.startsWith('a dispatch'))?.[1] ?? {};
        for (const env of [dispatched, { ...dispatched, ...withToken }]) {
          const { upload, requests } = ofFork(env);
          expect((await upload()).error?.message).toMatch(/octocat:main.*fork.*PROBARA_BRANCH/);
          expect(requests).toEqual([]);
        }
      });
    });

    it('sends the branch that was set', async () => {
      for (const env of [
        { ...DEPLOYED, PROBARA_BRANCH: 'feat/cart' },
        {
          ...PUSH,
          GITHUB_REF: 'refs/tags/v1',
          GITHUB_REF_NAME: 'v1',
          GITHUB_REF_TYPE: 'tag',
          PROBARA_BRANCH: 'feat/cart',
        },
      ]) {
        const { upload, to } = setup(env);
        await upload();
        expect(to(EXCHANGE)[0]?.body).toMatchObject({ branch: 'feat/cart' });
      }
    });

    it('sends the branch that was set also where the event names one, which Probara refuses', async () => {
      for (const env of [PUSH, OIDC]) {
        const { upload, to, scripted } = setup({ ...env, PROBARA_BRANCH: 'other' });
        scripted.exchange.push(refusal(403, 'snap_branch_mismatch'));
        const summary = await upload();
        expect(to(EXCHANGE)[0]?.body).toMatchObject({ branch: 'other' });
        expect(summary.error?.message).toContain('leave PROBARA_COMMIT, PROBARA_BRANCH');
      }
    });

    it('sends no branch on a push, whose own one the build keeps', async () => {
      const { upload, to, sent } = setup(PUSH);
      await upload();

      expect(to(EXCHANGE)[0]?.body).not.toHaveProperty('branch');
      expect(sent()).toMatchObject({ branch: 'feat/cart' });
      expect(sent()).not.toHaveProperty('pullRequestNumber');
    });
  });

  it('signs a GitHub Actions job in with its identity, and uses the project Probara answers', async () => {
    const { upload, requests, to, sent, lines } = setup(OIDC);

    const summary = await upload({ runUlid: undefined });

    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 1 });
    expect(requests[0]).toMatchObject({
      method: 'GET',
      url: `${GITHUB}&audience=${encodeURIComponent(BASE_URL)}`,
      bearer: REQUEST_TOKEN,
    });
    expect(to(EXCHANGE)).toEqual([
      {
        method: 'POST',
        url: `${EXCHANGE}/github-oidc`,
        bearer: null,
        body: { token: 'id-token-S3CRET-1', commit: MERGE, headCommit: HEAD },
      },
    ]);
    expect(sent()).toMatchObject({
      commit: MERGE,
      headCommit: HEAD,
      branch: 'feat/cart',
      pullRequestNumber: 7,
    });
    const builds = to('/api/v1/projects/');
    expect(builds.every(({ url }) => url.includes('/projects/SHOP/snap/'))).toBe(true);
    expect(new Set(builds.map(({ bearer }) => bearer))).toEqual(new Set(['snap-token-S3CRET-1']));
    expect(lines).toContain(
      'debug: Probara Snap signs in with the identity GitHub Actions gives the job (OIDC), in the project SHOP',
    );
    expect(lines.join('\n')).not.toContain('S3CRET');
  });

  it('names the project that was set, and the pull request only where the event names none', async () => {
    const { upload, to } = setup({ ...PUSH, PROBARA_PROJECT: 'SHOP' });

    await upload({ pullRequest: 7 });

    expect(to(EXCHANGE)[0]?.body).toEqual({
      token: 'id-token-S3CRET-1',
      commit: MERGE,
      pullRequestNumber: 7,
      project: 'SHOP',
    });
  });

  it('uses the token that was set before any identity of the job', async () => {
    const { upload, to, lines } = setup({
      ...OIDC,
      PROBARA_API_TOKEN: 'probara_app_S3CRET',
      PROBARA_PROJECT: 'SHOP',
    });

    expect(await upload()).toMatchObject({ status: 'uploaded' });

    expect(to(EXCHANGE)).toEqual([]);
    expect(to(GITHUB)).toEqual([]);
    expect(to('/snap/builds')[0]?.bearer).toBe('probara_app_S3CRET');
    expect(lines).toContain('debug: Probara Snap uses the API token of the job');
  });

  it('asks for a token by the running job on the pull request of a fork, which reads nothing', async () => {
    const { upload, to, sent, lines } = setup(FORK);

    const summary = await upload({ runUlid: '01J9Z3K4M5N6P7Q8R9S0T1V2R1' });

    expect(summary.status).toBe('uploaded');
    expect(to(EXCHANGE)).toMatchObject([
      {
        url: `${EXCHANGE}/github-tokenless`,
        bearer: null,
        body: {
          owner: 'acme',
          repository: 'shop',
          runId: 9876,
          runAttempt: 2,
          job: 'visual',
          commit: HEAD,
          branch: 'feat/cart',
          pullRequestNumber: 7,
        },
      },
    ]);
    expect(sent()).toMatchObject({
      commit: HEAD,
      branch: 'feat/cart',
      pullRequestNumber: 7,
      ciRunId: '9876',
      shard: { index: 0, total: 1 },
    });
    expect(sent().ciNonce).toMatch(/^9876-2-[0-9a-f]+$/);
    expect(sent()).not.toHaveProperty('headCommit');
    expect(sent()).not.toHaveProperty('runUlid');
    expect(to('/snap/settings')).toEqual([]);
    expect(lines).toContain(
      'debug: Probara Snap signs in as the running job of a pull request of a fork, in the project SHOP',
    );
  });

  it('keeps the shards of a fork in one build, under a nonce of its run', async () => {
    const shard = { index: 1, total: 3 };
    const given = setup(FORK);
    await given.upload({ shard });
    expect(given.sent()).toMatchObject({ ciNonce: '9876-2', shard });

    const named = setup({ ...FORK, PROBARA_SNAP_NONCE: 'visual' });
    await named.upload({ shard });
    expect(named.sent()).toMatchObject({ ciNonce: '9876-visual', shard });

    const finalized = await finalizeSnapBuildByNonce({ ...named.seams });
    expect(finalized.status).toBe('finalized');
    expect(named.to('builds:finalize')[0]).toMatchObject({
      bearer: 'snap-token-S3CRET-2',
      body: { ciNonce: '9876-visual' },
    });
  });

  it('sends no monitoring build of a fork', async () => {
    const { upload, requests } = setup(FORK);
    expect(await upload({ mode: 'monitoring' })).toMatchObject({
      status: 'failed',
      error: { message: 'the pull request of a fork sends no monitoring build without a token' },
    });
    expect(requests).toEqual([]);
  });

  it.each([
    [401, 'snap_oidc_token_invalid', 'PROBARA_BASE_URL'],
    [403, 'snap_oidc_not_enabled', 'turn on GitHub Actions OIDC in the Snap settings'],
    [403, 'github_app_not_installed', 'connect the GitHub integration'],
    [403, 'github_repository_not_linked', 'the Default one of the project'],
    [403, 'snap_commit_mismatch', 'PROBARA_COMMIT'],
    [403, 'snap_branch_mismatch', 'PROBARA_BRANCH'],
    [403, 'snap_pull_request_mismatch', 'PROBARA_SNAP_PULL_REQUEST'],
    [409, 'snap_project_ambiguous', 'PROBARA_PROJECT'],
    [422, 'snap_oidc_event_unsupported', 'pull_request_target'],
    [422, 'snap_branch_unresolved', 'set PROBARA_BRANCH to the branch of the commit'],
  ])(
    'says what to do about a %i %s, without another way in nor another try',
    async (status, code, hint) => {
      const { upload, to, scripted, lines } = setup({
        ...OIDC,
        GITHUB_EVENT_PATH: FORK.GITHUB_EVENT_PATH,
      });
      scripted.exchange.push(refusal(status, code));

      const summary = await upload();

      expect(summary).toMatchObject({ status: 'failed', error: { code, status } });
      expect(summary.error?.message).toContain(hint);
      expect(summary.error?.message).not.toContain('\n');
      expect(to(EXCHANGE).map(({ url }) => url)).toEqual([`${EXCHANGE}/github-oidc`]);
      expect(to('/snap/builds')).toEqual([]);
      expect(lines.join('\n')).not.toContain('S3CRET');
    },
  );

  it.each([
    ['snap_tokenless_unavailable', 'uploads without a token of fork pull requests'],
    ['snap_github_run_not_found', 'GitHub does not know this workflow run'],
    ['snap_github_run_not_active', 'no longer in progress'],
  ])('says what to do about a %s of a fork', async (code, hint) => {
    const { upload, scripted } = setup(FORK);
    scripted.exchange.push(refusal(403, code));
    expect((await upload()).error?.message).toContain(hint);
  });

  it('explains a build that is not the one the job signed in for', async () => {
    const { upload, scripted } = setup(OIDC);
    scripted.create.push(refusal(403, 'snap_ci_token_mismatch'));
    expect((await upload()).error).toMatchObject({
      code: 'snap_ci_token_mismatch',
      message: expect.stringMatching(
        /PROBARA_COMMIT.*PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS only in a merge_group run/,
      ) as string,
    });
  });

  it('tries an exchange again up to 3 times when GitHub or Probara fails, then gives up', async () => {
    const recovered = setup(OIDC);
    recovered.scripted.github.push(new Error('connect ECONNRESET'));
    recovered.scripted.exchange.push(
      refusal(503, 'github_unavailable'),
      refusal(500, 'internal_error'),
      new Error('socket hang up'),
    );
    expect((await recovered.upload()).status).toBe('uploaded');
    expect(recovered.to(EXCHANGE)).toHaveLength(4);

    const down = setup(OIDC);
    down.scripted.exchange.push(
      ...Array.from({ length: 6 }, () => refusal(503, 'github_unavailable')),
    );
    expect(await down.upload()).toMatchObject({
      status: 'failed',
      error: { code: 'github_unavailable', status: 503 },
    });
    expect(down.to(EXCHANGE)).toHaveLength(4);
  });

  it('waits as long as a 429 of the sign-in asks, and gives up past the 30 seconds a sign-in may take', async () => {
    const waited: number[] = [];
    const sleep = (ms: number) => {
      waited.push(ms);
      return Promise.resolve();
    };
    const recovered = setup(OIDC);
    recovered.scripted.exchange.push(refusal(429, 'too_many_requests', { 'retry-after': '7' }));
    expect((await recovered.upload({ sleep })).status).toBe('uploaded');
    expect(waited).toEqual([7000]);

    const busy = setup(OIDC);
    busy.scripted.exchange.push(refusal(429, 'too_many_requests', { 'retry-after': '120' }));
    const summary = await busy.upload({ sleep });
    expect(summary).toMatchObject({ status: 'failed', error: { code: 'too_many_requests' } });
    expect(summary.error?.message).toContain('run the job again later');
    expect(busy.to(EXCHANGE)).toHaveLength(1);
    expect(waited).toEqual([7000]);
  });

  it('spends at most 30 seconds on a sign-in nobody answers', async () => {
    const { upload, clock, to } = setup(OIDC);
    const timeouts = vi.spyOn(AbortSignal, 'timeout');
    try {
      const summary = await upload({
        fetch: () => {
          clock.now += Number(timeouts.mock.lastCall?.[0]);
          return Promise.reject(new DOMException('timed out', 'TimeoutError'));
        },
        sleep: (ms) => {
          clock.now += ms;
          return Promise.resolve();
        },
      });
      expect(summary.error?.message).toContain('Could not get the identity of the job');
    } finally {
      timeouts.mockRestore();
    }
    expect(clock.now - START).toBeGreaterThan(0);
    expect(clock.now - START).toBeLessThanOrEqual(30_000);
    expect(to(EXCHANGE)).toEqual([]);
  });

  it('never follows a redirect with the identity of the job, and says where it went', async () => {
    const reached: (string | undefined)[] = [];
    const listen = async (listener: RequestListener) => {
      const server = createServer(listener);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
    };
    const other = await listen((request, response) => {
      reached.push(request.url);
      response.end(JSON.stringify({ value: 'id-token-S3CRET' }));
    });
    const redirecting = await listen((request, response) => {
      if (request.url?.startsWith('/identity') === true) {
        response.end(JSON.stringify({ value: 'id-token-S3CRET' }));
        return;
      }
      response.writeHead(307, { location: `${other.url}/taken?code=S3CRET` }).end();
    });
    try {
      const { upload, lines } = setup({ ...OIDC, PROBARA_BASE_URL: redirecting.url });
      const signIn = (path: string) =>
        upload({
          env: {
            ...OIDC,
            PROBARA_BASE_URL: redirecting.url,
            ACTIONS_ID_TOKEN_REQUEST_URL: `${redirecting.url}${path}`,
          },
          fetch,
        });
      const probara = await signIn('/identity?job=1');
      const github = await signIn('/moved?job=1');

      expect(probara.error?.message).toBe(
        `the Snap sign-in was redirected to ${other.url}, and a redirect is not followed with the identity of the job: set PROBARA_BASE_URL to the final address of Probara`,
      );
      expect(github.error?.message).toBe(
        `the request for the identity of the job was redirected to ${other.url}, and a redirect is not followed with the identity of the job`,
      );
      expect(reached).toEqual([]);
      expect(lines.join('\n')).not.toContain('S3CRET');
    } finally {
      other.server.close();
      redirecting.server.close();
    }
  });

  it('keeps a token that still works when its renewal fails, and tries again later', async () => {
    const shots = Array.from({ length: 9 }, (_, index) => shot(index));
    const recovered = setup(OIDC);
    recovered.clock.uploadMs = 60_000;
    recovered.scripted.exchange.push(undefined, refusal(403, 'snap_oidc_not_enabled'));
    expect(await recovered.upload({ screenshots: shots })).toMatchObject({
      status: 'uploaded',
      files: 9,
    });
    expect(recovered.to(EXCHANGE)).toHaveLength(3);

    const ended = setup(OIDC);
    ended.clock.uploadMs = 100_000;
    ended.scripted.exchange.push(
      undefined,
      ...Array.from({ length: 9 }, () => refusal(403, 'snap_oidc_not_enabled')),
    );
    expect(await ended.upload({ screenshots: shots })).toMatchObject({
      status: 'failed',
      files: 6,
      error: { code: 'snap_oidc_not_enabled' },
    });
  });

  it('counts the life of a token by the clock of Probara, not by the one of the runner', async () => {
    const { upload, clock, to } = setup(OIDC);
    clock.ahead = 570_000;
    clock.uploadMs = 20_000;
    const screenshots = Array.from({ length: 6 }, (_, index) => shot(index));
    expect(await upload({ screenshots })).toMatchObject({ status: 'uploaded', files: 6 });
    expect(to(EXCHANGE)).toHaveLength(1);
  });

  it('takes the pull request of a deleted fork for one of a fork', async () => {
    const { upload, to } = setup({ ...PULL_REQUEST, GITHUB_EVENT_PATH: eventOf(null) });
    await upload();
    expect(to(EXCHANGE).map(({ url }) => url)).toEqual([`${EXCHANGE}/github-tokenless`]);
  });

  it('names the sign-in, not a token nobody set, when Probara refuses to read the builds', async () => {
    const { seams } = setup(OIDC);
    const summary = await waitForSnapBuild({
      ...seams,
      cwd: scratch,
      fetch: (input, init) =>
        (input instanceof Request ? input.url : input.toString()).includes('/snap/builds')
          ? Promise.resolve(refusal(403, 'forbidden'))
          : seams.fetch(input, init),
    });
    expect(summary).toMatchObject({ status: 'failed', error: { code: 'forbidden' } });
    expect(summary.error?.message).toContain('the job signs in to Snap with its own identity');
    expect(summary.error?.message).not.toContain('PROBARA_API_TOKEN');
  });

  it('says which permission the job lacks when GitHub gives no identity', async () => {
    const { upload, scripted, to } = setup(OIDC);
    scripted.github.push(json(403, {}));
    expect((await upload()).error?.message).toContain('id-token: write');
    expect(to(GITHUB)).toHaveLength(1);
    expect(to(EXCHANGE)).toEqual([]);
  });

  it('renews the token during a long upload, once for all the files in flight', async () => {
    const { upload, to, clock, lines } = setup(OIDC);
    clock.uploadMs = 100_000;

    const summary = await upload({
      concurrency: 3,
      screenshots: Array.from({ length: 9 }, (_, index) => shot(index)),
    });

    expect(summary).toMatchObject({ status: 'uploaded', files: 9 });
    expect(to('/github-oidc')).toHaveLength(2);
    expect(to(GITHUB).map(({ url }) => url)).toHaveLength(2);
    expect(to(':finalize')[0]?.bearer).toBe('snap-token-S3CRET-2');
    expect(lines.join('\n')).not.toContain('S3CRET');
  });

  it('names the permission a job of GitHub Actions lacks when no token is set', async () => {
    const { upload, requests } = setup({ ...PULL_REQUEST, PROBARA_PROJECT: 'SHOP' });
    expect(await upload()).toMatchObject({
      status: 'failed',
      error: {
        message:
          'The API token is not set: pass apiToken or set PROBARA_API_TOKEN, or give the job the permission id-token: write',
      },
    });
    expect(requests).toEqual([]);
  });

  it('asks for no token in a dry run, or while reporting is off', async () => {
    const dry = setup(OIDC);
    expect((await dry.upload({ dryRun: true })).status).toBe('dry-run');
    const off = setup({ ...OIDC, PROBARA_ENABLED: 'false' });
    expect((await off.upload()).status).toBe('disabled');
    const outside = setup({ PROBARA_COMMIT: HEAD, PROBARA_BRANCH: 'main' });
    expect((await outside.upload()).status).toBe('disabled');
    expect([dry, off, outside].flatMap(({ requests }) => requests)).toEqual([]);
  });

  it('waits for a build with the identity of the job, which a fork cannot do', async () => {
    const own = setup(OIDC);
    expect(await waitForSnapBuild({ ...own.seams, cwd: scratch })).toMatchObject({
      status: 'complete',
    });
    expect(own.to('/snap/builds')[0]?.bearer).toBe('snap-token-S3CRET-1');

    const fork = setup(FORK);
    const summary = await waitForSnapBuild({ ...fork.seams, cwd: scratch });
    expect(summary.error?.message).toContain('the pull request of a fork cannot read builds');
    expect(fork.requests).toEqual([]);

    const refused = setup(OIDC);
    refused.scripted.exchange.push(refusal(403, 'snap_oidc_not_enabled'));
    const { error } = await waitForSnapBuild({ ...refused.seams, cwd: scratch });
    expect(error?.message).toMatch(/snap_oidc_not_enabled: [^:]*$/);
  });
});
