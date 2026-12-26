import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { resolveSnapSource } from './snap-source.js';

const scratch = mkdtempSync(join(tmpdir(), 'probara-core-snap-source-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const HEAD = 'b'.repeat(40);
const MERGE = 'c'.repeat(40);
const GITHUB_TOKEN = 'ghs_S3CRETtoken';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Probara',
      GIT_AUTHOR_EMAIL: 'snap@probara.test',
      GIT_COMMITTER_NAME: 'Probara',
      GIT_COMMITTER_EMAIL: 'snap@probara.test',
    },
  }).trim();
}

const checkout = join(scratch, 'checkout');
const outside = join(scratch, 'outside');
mkdirSync(outside);
git(scratch, 'init', '--quiet', '--initial-branch=feat/cart', checkout);
git(checkout, 'commit', '--quiet', '--allow-empty', '-m', 'first');
git(checkout, 'remote', 'add', 'origin', 'https://user:s3cret@github.com/acme/shop.git');
const local = git(checkout, 'rev-parse', 'HEAD');

describe('resolveSnapSource', () => {
  it('takes an option over its variable, and the variable over what the CI says', async () => {
    const env = {
      GITLAB_CI: 'true',
      CI_COMMIT_SHA: MERGE,
      CI_COMMIT_REF_NAME: 'detected',
      CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main',
      CI_MERGE_REQUEST_IID: '21',
    };
    const variables = {
      ...env,
      PROBARA_COMMIT: HEAD,
      PROBARA_BRANCH: 'variable',
      PROBARA_SNAP_BASE_BRANCH: 'develop',
      PROBARA_SNAP_PULL_REQUEST: '40',
    };
    expect(await resolveSnapSource({ env, cwd: outside })).toMatchObject({
      commit: MERGE,
      branch: 'detected',
      baseBranch: 'main',
      pullRequestNumber: 21,
      ciProvider: 'gitlab',
    });
    expect(await resolveSnapSource({ env: variables, cwd: outside })).toMatchObject({
      commit: HEAD,
      branch: 'variable',
      baseBranch: 'develop',
      pullRequestNumber: 40,
    });
    const options = {
      commit: 'D'.repeat(40),
      branch: 'option',
      baseBranch: 'release',
      pullRequest: 50,
    };
    expect(await resolveSnapSource({ ...options, env: variables, cwd: outside })).toMatchObject({
      commit: 'd'.repeat(40),
      branch: 'option',
      baseBranch: 'release',
      pullRequestNumber: 50,
    });
  });

  it('takes false for no pull request, and names a value that is neither', async () => {
    const env = { GITLAB_CI: 'true', CI_COMMIT_SHA: HEAD, CI_MERGE_REQUEST_IID: '21' };
    expect(await resolveSnapSource({ env, cwd: outside, pullRequest: false })).not.toHaveProperty(
      'pullRequestNumber',
    );
    expect(
      (await resolveSnapSource({ env: { ...env, PROBARA_SNAP_PULL_REQUEST: 'x' }, cwd: outside }))
        .problems,
    ).toEqual([
      'PROBARA_SNAP_PULL_REQUEST must be the number of a pull request, or false for none',
    ]);
    expect((await resolveSnapSource({ env, cwd: outside, pullRequest: 1.5 })).problems).toEqual([
      'pullRequest must be the number of a pull request, or false for none',
    ]);
  });

  it('reads the commit, the branch and the repository from git without a CI', async () => {
    expect(await resolveSnapSource({ env: {}, cwd: checkout })).toEqual({
      commit: local,
      branch: 'feat/cart',
      repository: 'acme/shop',
      problems: [],
    });
    const detached = join(scratch, 'detached');
    git(scratch, 'clone', '--quiet', checkout, detached);
    git(detached, 'checkout', '--quiet', '--detach');
    expect(await resolveSnapSource({ env: {}, cwd: detached })).not.toHaveProperty('branch');
    expect(await resolveSnapSource({ env: {}, cwd: outside })).toEqual({ problems: [] });
  });

  it('asks git for the commit a CI names by a ref or not at all, but never on GitHub', async () => {
    const commitOf = async (env: Record<string, string>) =>
      (await resolveSnapSource({ env, cwd: checkout })).commit;
    expect(await commitOf({ BUILDKITE: 'true', BUILDKITE_COMMIT: 'HEAD' })).toBe(local);
    expect(await commitOf({ JENKINS_URL: 'https://ci' })).toBe(local);
    expect(
      await commitOf({ GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request_target' }),
    ).toBeUndefined();
    expect(await commitOf({ PROBARA_COMMIT: 'abc123' })).toBe('abc123');
  });

  it('gives the merge commit the CI built, unless another base branch was set', async () => {
    const env = {
      GITLAB_CI: 'true',
      CI_COMMIT_SHA: MERGE,
      CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: HEAD,
      CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main',
      PROBARA_COMMIT: HEAD,
    };
    expect(await resolveSnapSource({ env, cwd: outside })).toMatchObject({
      commit: HEAD,
      testMerge: MERGE,
    });
    expect(
      await resolveSnapSource({ env, cwd: outside, baseBranch: 'release' }),
    ).not.toHaveProperty('testMerge');
  });

  describe('the pull request of a GitHub push', () => {
    const env = {
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'push',
      GITHUB_EVENT_PATH: '/event.json',
      GITHUB_REPOSITORY: 'acme/shop',
      GITHUB_REF_NAME: 'feat/cart',
      GITHUB_SHA: HEAD,
      GITHUB_TOKEN,
    };
    function resolving(
      answer: () => Promise<Response>,
      extra: Record<string, string> = {},
      payload: unknown = { repository: { default_branch: 'main' } },
    ) {
      const requests: { url: string; headers: Headers; signal: AbortSignal | null | undefined }[] =
        [];
      const lines: string[] = [];
      const write = (message: string) => lines.push(message);
      return {
        requests,
        lines,
        source: resolveSnapSource({
          env: { ...env, ...extra },
          cwd: outside,
          readFile: () => JSON.stringify(payload),
          findPullRequest: true,
          logger: { debug: write, info: write, warn: write, error: write },
          fetch: (input, init) => {
            requests.push({
              url: input as string,
              headers: new Headers(init?.headers),
              signal: init?.signal,
            });
            return answer();
          },
        }),
      };
    }
    const pulls =
      (...items: unknown[]) =>
      () =>
        Promise.resolve(Response.json(items));

    it('is the open one whose head is the commit', async () => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      const { source, requests } = resolving(
        pulls(
          { number: 7, head: { sha: MERGE }, base: { ref: 'develop' } },
          { number: 8, head: { sha: HEAD }, base: { ref: 'release' } },
        ),
      );

      expect(await source).toMatchObject({ pullRequestNumber: 8, baseBranch: 'release' });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe(
        'https://api.github.com/repos/acme/shop/pulls?state=open&head=acme%3Afeat%2Fcart&per_page=30',
      );
      expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${GITHUB_TOKEN}`);
      expect(timeout).toHaveBeenCalledWith(10_000);
      expect(requests[0]?.signal).toBe(timeout.mock.results[0]?.value);
    });

    it.each(['deployment_status', 'deployment'])(
      'is found by the commit for a %s, whose branch stays the one of its environment',
      async (event) => {
        const deployment = { GITHUB_EVENT_NAME: event, GITHUB_REF_NAME: 'main' };
        const payload = {
          repository: { default_branch: 'main' },
          deployment: { sha: HEAD, environment: 'Preview' },
        };
        const head = { sha: HEAD, ref: 'feat/cart', repo: { full_name: 'acme/shop' } };
        const { source, requests } = resolving(
          pulls(
            { number: 7, state: 'closed', head, base: { ref: 'old' } },
            { number: 8, state: 'open', head, base: { ref: 'release' } },
          ),
          deployment,
          payload,
        );
        const found = await source;
        expect(found).toMatchObject({
          commit: HEAD,
          branch: 'deployment/Preview',
          pullRequestNumber: 8,
          baseBranch: 'release',
        });
        expect(found).not.toHaveProperty('builtCommit');
        expect(found).not.toHaveProperty('isOfFork');
        expect(requests[0]?.url).toBe(
          `https://api.github.com/repos/acme/shop/commits/${HEAD}/pulls?per_page=30`,
        );

        const fork = { ...head, repo: { full_name: 'octocat/shop', owner: { login: 'octocat' } } };
        const forked = resolving(
          pulls({ number: 9, state: 'open', head: fork }),
          deployment,
          payload,
        );
        expect(await forked.source).toMatchObject({
          branch: 'deployment/Preview',
          pullRequestNumber: 9,
          isOfFork: true,
        });
      },
    );

    it('is found for the branch a repository_dispatch names', async () => {
      const { source } = resolving(
        pulls({ number: 8, head: { sha: HEAD }, base: { ref: 'release' } }),
        { GITHUB_EVENT_NAME: 'repository_dispatch' },
      );
      expect(await source).toMatchObject({ pullRequestNumber: 8, baseBranch: 'release' });
    });

    it('leaves the environment of a deployment as the branch when nothing else names one', async () => {
      const source = await resolveSnapSource({
        env: { ...env, GITHUB_EVENT_NAME: 'deployment_status', GITHUB_REF_NAME: '' },
        cwd: outside,
        readFile: () =>
          JSON.stringify({
            repository: { default_branch: 'main' },
            deployment: { sha: HEAD, environment: 'Preview' },
          }),
      });
      expect(source).toMatchObject({ commit: HEAD, branch: 'deployment/Preview' });
    });

    describe('of a commit that is not the one checked out', () => {
      const onMain = join(scratch, 'on-main');
      mkdirSync(onMain);
      git(onMain, 'init', '--quiet', '--initial-branch=main');
      git(onMain, 'commit', '--quiet', '--allow-empty', '-m', 'one');
      const older = git(onMain, 'rev-parse', 'HEAD');
      git(onMain, 'commit', '--quiet', '--allow-empty', '-m', 'two');
      const tip = git(onMain, 'rev-parse', 'HEAD');
      git(onMain, 'update-ref', 'refs/remotes/origin/main', tip);
      const dispatched = (sha: string, fetchImpl = pulls()) => {
        const urls: string[] = [];
        return {
          urls,
          source: resolveSnapSource({
            env: {
              ...env,
              GITHUB_EVENT_NAME: 'repository_dispatch',
              GITHUB_REF_NAME: 'main',
              GITHUB_SHA: tip,
            },
            cwd: onMain,
            findPullRequest: true,
            fetch: (input) => {
              urls.push(input instanceof Request ? input.url : input.toString());
              return fetchImpl();
            },
            readFile: () =>
              JSON.stringify({
                repository: { default_branch: 'main' },
                client_payload: { git: { sha } },
              }),
          }),
        };
      };

      it('never takes the name of the branch checked out, and looks its pull request up by the commit', async () => {
        const unknown = dispatched(HEAD);
        expect(await unknown.source).not.toHaveProperty('branch');
        expect(unknown.urls).toEqual([
          `https://api.github.com/repos/acme/shop/commits/${HEAD}/pulls?per_page=30`,
        ]);
        const head = { sha: HEAD, ref: 'feat/cart', repo: { full_name: 'acme/shop' } };
        const { source } = dispatched(
          HEAD,
          pulls({ number: 8, state: 'open', head, base: { ref: 'main' } }),
        );
        expect(await source).toMatchObject({ branch: 'feat/cart', pullRequestNumber: 8 });
        const set = await resolveSnapSource({ env: { PROBARA_COMMIT: HEAD }, cwd: onMain });
        expect(set).not.toHaveProperty('branch');
      });

      it('is of the default branch when the history of that branch holds it', async () => {
        expect(await dispatched(older).source).toMatchObject({ commit: older, branch: 'main' });
        expect(await dispatched(tip).source).toMatchObject({ commit: tip, branch: 'main' });
      });

      it('is never the one checked out for a deployment', async () => {
        const deployed = (environment?: string) =>
          resolveSnapSource({
            env: {
              ...env,
              GITHUB_EVENT_NAME: 'deployment_status',
              GITHUB_REF_NAME: 'main',
              GITHUB_SHA: tip,
            },
            cwd: onMain,
            readFile: () =>
              JSON.stringify({
                repository: { default_branch: 'main' },
                deployment: { sha: tip, environment, production_environment: true },
              }),
          });
        expect(await deployed('Production')).toMatchObject({ branch: 'deployment/Production' });
        expect(await deployed()).not.toHaveProperty('branch');
      });
    });

    it.each([
      ['no pull request', pulls()],
      ['a pull request of another commit', pulls({ number: 7, head: { sha: MERGE } })],
      ['a refusal', () => Promise.resolve(new Response('{}', { status: 403 }))],
      ['no JSON', () => Promise.resolve(new Response('<html>'))],
      ['a network error', () => Promise.reject(new Error(`reset ${GITHUB_TOKEN}`))],
    ])('stays unknown, quietly, on %s', async (_answer, answer) => {
      const { source, requests, lines } = resolving(answer);
      expect(await source).toMatchObject({ commit: HEAD, branch: 'feat/cart', problems: [] });
      expect(await source).not.toHaveProperty('pullRequestNumber');
      expect(requests).toHaveLength(1);
      expect(lines.join()).not.toContain(GITHUB_TOKEN);
    });

    it.each([
      ['without a token', { GITHUB_TOKEN: '' }],
      ['on the default branch, whose build is a reference', { GITHUB_REF_NAME: 'main' }],
      ['when the pull request was set', { PROBARA_SNAP_PULL_REQUEST: 'false' }],
      ['on a pull request event', { GITHUB_REF: 'refs/pull/17/merge' }],
      ['on another provider', { GITHUB_ACTIONS: '' }],
    ])('is not asked for %s', async (_case, extra) => {
      const { source, requests } = resolving(pulls(), extra);
      await source;
      expect(requests).toEqual([]);
    });
  });
});
