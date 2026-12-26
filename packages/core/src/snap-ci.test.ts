import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectCiSource } from './ci.js';
import { detectSnapCiSource } from './snap-ci.js';

const github = {
  GITHUB_ACTIONS: 'true',
  GITHUB_REF_NAME: 'main',
  GITHUB_HEAD_REF: '',
  GITHUB_SHA: 'a1b2c3d4',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_REPOSITORY: 'acme/shop',
  GITHUB_RUN_ID: '9876',
  GITHUB_WORKFLOW: 'CI',
  GITHUB_RUN_NUMBER: '42',
};

describe('detectSnapCiSource', () => {
  const HEAD = 'b'.repeat(40);
  const MERGE = 'c'.repeat(40);
  const pullRequest = {
    ...github,
    GITHUB_SHA: MERGE,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: '/github/workflow/event.json',
    GITHUB_REF: 'refs/pull/17/merge',
    GITHUB_HEAD_REF: 'feat/cart',
    GITHUB_BASE_REF: 'main',
    GITHUB_RUN_ATTEMPT: '2',
  };
  const event = () => JSON.stringify({ pull_request: { head: { sha: HEAD } } });

  it('reads the head commit of a GitHub pull request from the event payload, not the merge commit', () => {
    const read: string[] = [];
    const info = detectSnapCiSource(pullRequest, (path) => {
      read.push(path);
      return event();
    });

    expect(info.headCommit).toBe(HEAD);
    expect(info.commit).toBe(MERGE);
    expect(read).toEqual(['/github/workflow/event.json']);
  });

  it('reads the event payload from the file at GITHUB_EVENT_PATH', () => {
    const dir = mkdtempSync(join(tmpdir(), 'probara-core-ci-'));
    try {
      const path = join(dir, 'event.json');
      writeFileSync(path, event());
      expect(detectSnapCiSource({ ...pullRequest, GITHUB_EVENT_PATH: path }).headCommit).toBe(HEAD);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('takes the commit as the head commit outside a pull request, or without a readable payload', () => {
    const unreadable = () => {
      throw new Error('ENOENT');
    };
    expect(detectSnapCiSource(github, event).headCommit).toBe('a1b2c3d4');
    expect(detectSnapCiSource(pullRequest, unreadable).headCommit).toBe(MERGE);
    expect(detectSnapCiSource(pullRequest, () => '{"pull_request":{}}').headCommit).toBe(MERGE);
    expect(detectSnapCiSource(pullRequest, () => 'not json').headCommit).toBe(MERGE);
    expect(
      detectSnapCiSource({ GITLAB_CI: 'true', CI_COMMIT_SHA: HEAD }, unreadable).headCommit,
    ).toBe(HEAD);
    expect(
      detectSnapCiSource({ ...pullRequest, PROBARA_COMMIT: 'd'.repeat(40) }, event),
    ).toMatchObject({ commit: 'd'.repeat(40), headCommit: 'd'.repeat(40) });
  });

  it('reads the base branch each provider documents for a pull request', () => {
    const base = (env: Record<string, string>) => detectSnapCiSource(env, event).baseBranch;

    expect(base(pullRequest)).toBe('main');
    expect(base(github)).toBeUndefined();
    expect(base({ GITLAB_CI: 'true', CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'develop' })).toBe(
      'develop',
    );
    expect(base({ TF_BUILD: 'True', SYSTEM_PULLREQUEST_TARGETBRANCH: 'refs/heads/main' })).toBe(
      'main',
    );
    expect(base({ JENKINS_URL: 'https://ci', CHANGE_TARGET: 'main' })).toBe('main');
    expect(base({ BITBUCKET_BUILD_NUMBER: '3', BITBUCKET_PR_DESTINATION_BRANCH: 'main' })).toBe(
      'main',
    );
    expect(base({ BUILDKITE: 'true', BUILDKITE_PULL_REQUEST_BASE_BRANCH: 'main' })).toBe('main');
    expect(base({ CIRCLECI: 'true', CIRCLE_BRANCH: 'feat/cart' })).toBeUndefined();
  });

  it('derives the nonce from the run id and attempt on GitHub, and from the pipeline id elsewhere', () => {
    const nonce = (env: Record<string, string>) => detectSnapCiSource(env, event).snapNonce;

    expect(nonce(pullRequest)).toBe('9876-2');
    expect(nonce(github)).toBe('9876-1');
    expect(nonce({ GITHUB_ACTIONS: 'true' })).toBeUndefined();
    expect(nonce({ GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' })).toBe('4521');
    expect(nonce({ CIRCLECI: 'true', CIRCLE_WORKFLOW_ID: 'f3a1' })).toBe('f3a1');
    expect(nonce({ TF_BUILD: 'True', BUILD_BUILDID: '88' })).toBe('88');
    expect(nonce({ JENKINS_URL: 'https://ci', BUILD_TAG: 'jenkins-shop-12' })).toBe(
      'jenkins-shop-12',
    );
    expect(nonce({ BITBUCKET_BUILD_NUMBER: '3', BITBUCKET_PIPELINE_UUID: '{ab-1}' })).toBe(
      '{ab-1}',
    );
    expect(nonce({ BUILDKITE: 'true', BUILDKITE_BUILD_ID: '0190-ab' })).toBe('0190-ab');
    expect(nonce({ PATH: '/usr/bin' })).toBeUndefined();
  });

  it('adds its fields to what detectCiSource reports, which stays as it was', () => {
    const before = {
      provider: 'github-actions',
      branch: 'feat/cart',
      commit: MERGE,
      buildUrl: 'https://github.com/acme/shop/actions/runs/9876',
      buildName: 'CI #42',
      repository: 'acme/shop',
      pullRequestNumber: 17,
      workflow: 'CI',
      ciRunId: '9876',
      ciRunAttempt: 2,
    };

    expect(detectCiSource(pullRequest)).toEqual(before);
    expect(detectSnapCiSource(pullRequest, event)).toEqual({
      ...before,
      headCommit: HEAD,
      baseBranch: 'main',
      snapNonce: '9876-2',
      runId: '9876',
      runAttempt: 2,
    });
  });

  const payload = (value: unknown) => () => JSON.stringify(value);

  it('reads the pull request number each provider documents, and none where it says there is none', () => {
    const number = (env: Record<string, string>) =>
      detectSnapCiSource(env, payload({})).pullRequestNumber;

    expect(number({ GITLAB_CI: 'true', CI_MERGE_REQUEST_IID: '21' })).toBe(21);
    expect(
      number({
        GITLAB_CI: 'true',
        CI_COMMIT_REF_NAME: 'feat/cart',
        CI_DEFAULT_BRANCH: 'main',
        CI_OPEN_MERGE_REQUESTS: 'acme/shop!333,acme/shop!334',
      }),
    ).toBe(333);
    expect(
      number({
        GITLAB_CI: 'true',
        CI_COMMIT_REF_NAME: 'main',
        CI_DEFAULT_BRANCH: 'main',
        CI_OPEN_MERGE_REQUESTS: 'acme/shop!333',
      }),
    ).toBeUndefined();
    expect(
      number({ CIRCLECI: 'true', CIRCLE_PULL_REQUEST: 'https://github.com/acme/shop/pull/22' }),
    ).toBe(22);
    expect(number({ CIRCLECI: 'true' })).toBeUndefined();
    expect(number({ TRAVIS: 'true', TRAVIS_PULL_REQUEST: '23' })).toBe(23);
    expect(number({ TRAVIS: 'true', TRAVIS_PULL_REQUEST: 'false' })).toBeUndefined();
    expect(number({ BUILDKITE: 'true', BUILDKITE_PULL_REQUEST: '24' })).toBe(24);
    expect(number({ BUILDKITE: 'true', BUILDKITE_PULL_REQUEST: 'false' })).toBeUndefined();
    expect(number({ BITRISE_IO: 'true', BITRISE_PULL_REQUEST: '25' })).toBe(25);
    expect(number({ TF_BUILD: 'True', SYSTEM_PULLREQUEST_PULLREQUESTNUMBER: '26' })).toBe(26);
    expect(
      number({
        TF_BUILD: 'True',
        BUILD_REPOSITORY_PROVIDER: 'TfsGit',
        SYSTEM_PULLREQUEST_PULLREQUESTID: '27',
      }),
    ).toBe(27);
    expect(
      number({
        TF_BUILD: 'True',
        BUILD_REPOSITORY_PROVIDER: 'GitHub',
        SYSTEM_PULLREQUEST_PULLREQUESTID: '987654321',
      }),
    ).toBeUndefined();
    expect(number({ JENKINS_URL: 'https://ci', CHANGE_ID: '28' })).toBe(28);
    expect(number({ BITBUCKET_BUILD_NUMBER: '3', BITBUCKET_PR_ID: '29' })).toBe(29);
  });

  it('leaves the ordinary source of a run as it was where Snap reads more', () => {
    const env = {
      GITLAB_CI: 'true',
      CI_COMMIT_REF_NAME: 'feat/cart',
      CI_COMMIT_SHA: MERGE,
      CI_MERGE_REQUEST_IID: '21',
      CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: HEAD,
    };
    expect(detectCiSource(env)).toEqual({
      provider: 'gitlab',
      branch: 'feat/cart',
      commit: MERGE,
    });
    expect(detectCiSource({ TRAVIS: 'true', TRAVIS_COMMIT: MERGE })).toEqual({});
  });

  it('reads the head commit of a merge request pipeline that builds a test merge', () => {
    const headOf = (env: Record<string, string>) => {
      const { commit, headCommit } = detectSnapCiSource(env, payload({}));
      return { commit, headCommit };
    };
    const both = { commit: MERGE, headCommit: HEAD };

    expect(
      headOf({
        GITLAB_CI: 'true',
        CI_COMMIT_SHA: MERGE,
        CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: HEAD,
      }),
    ).toEqual(both);
    expect(
      headOf({
        TF_BUILD: 'True',
        BUILD_SOURCEVERSION: MERGE,
        SYSTEM_PULLREQUEST_SOURCECOMMITID: HEAD,
      }),
    ).toEqual(both);
    expect(headOf({ TRAVIS: 'true', TRAVIS_COMMIT: MERGE, TRAVIS_PULL_REQUEST_SHA: HEAD })).toEqual(
      both,
    );
  });

  it('reads Travis, where the branch of a pull request build is its target', () => {
    const travis = {
      TRAVIS: 'true',
      TRAVIS_COMMIT: MERGE,
      TRAVIS_BRANCH: 'main',
      TRAVIS_BUILD_ID: '7001',
      TRAVIS_BUILD_WEB_URL: 'https://app.travis-ci.com/acme/shop/builds/7001',
      TRAVIS_PULL_REQUEST: 'false',
    };
    expect(detectSnapCiSource(travis)).toEqual({
      provider: 'travis',
      branch: 'main',
      commit: MERGE,
      headCommit: MERGE,
      buildUrl: 'https://app.travis-ci.com/acme/shop/builds/7001',
      snapNonce: '7001',
      runId: '7001',
    });
    expect(
      detectSnapCiSource({
        ...travis,
        TRAVIS_PULL_REQUEST: '23',
        TRAVIS_PULL_REQUEST_BRANCH: 'feat/cart',
        TRAVIS_PULL_REQUEST_SHA: HEAD,
      }),
    ).toMatchObject({
      branch: 'feat/cart',
      baseBranch: 'main',
      headCommit: HEAD,
      pullRequestNumber: 23,
    });
    expect(
      detectSnapCiSource({ ...travis, TRAVIS_BRANCH: 'v1.2.0', TRAVIS_TAG: 'v1.2.0' }),
    ).not.toHaveProperty('branch');
  });

  it('reads Bitrise and Heroku CI', () => {
    expect(
      detectSnapCiSource({
        BITRISE_IO: 'true',
        BITRISE_GIT_COMMIT: HEAD,
        BITRISE_GIT_BRANCH: 'feat/cart',
        BITRISEIO_GIT_BRANCH_DEST: 'main',
        BITRISE_PULL_REQUEST: '25',
        BITRISE_BUILD_URL: 'https://app.bitrise.io/build/ab',
        BITRISEIO_PIPELINE_ID: 'pipe-1',
      }),
    ).toEqual({
      provider: 'bitrise',
      branch: 'feat/cart',
      baseBranch: 'main',
      commit: HEAD,
      headCommit: HEAD,
      pullRequestNumber: 25,
      buildUrl: 'https://app.bitrise.io/build/ab',
      snapNonce: 'pipe-1',
      runId: 'pipe-1',
    });
    expect(
      detectSnapCiSource({
        HEROKU_TEST_RUN_ID: 'run-9',
        HEROKU_TEST_RUN_COMMIT_VERSION: HEAD,
        HEROKU_TEST_RUN_BRANCH: 'feat/cart',
      }),
    ).toEqual({
      provider: 'heroku',
      branch: 'feat/cart',
      commit: HEAD,
      headCommit: HEAD,
      snapNonce: 'run-9',
      runId: 'run-9',
    });
  });

  it('reads the source branch of a Jenkins change build, whose branch name is the change', () => {
    const jenkins = { JENKINS_URL: 'https://ci', BRANCH_NAME: 'PR-28', CHANGE_BRANCH: 'feat/cart' };
    expect(detectSnapCiSource(jenkins).branch).toBe('feat/cart');
    expect(detectSnapCiSource({ ...jenkins, PROBARA_BRANCH: 'mine' }).branch).toBe('mine');
    expect(detectCiSource(jenkins).branch).toBe('PR-28');
  });

  it('reads the default branch where the CI says it', () => {
    const defaultOf = (env: Record<string, string>) =>
      detectSnapCiSource(env, payload({ repository: { default_branch: 'trunk' } })).defaultBranch;

    expect(defaultOf(pullRequest)).toBe('trunk');
    expect(defaultOf({ GITLAB_CI: 'true', CI_DEFAULT_BRANCH: 'develop' })).toBe('develop');
    expect(defaultOf({ BUILDKITE: 'true', BUILDKITE_PIPELINE_DEFAULT_BRANCH: 'main' })).toBe(
      'main',
    );
    expect(defaultOf({ CIRCLECI: 'true' })).toBeUndefined();
  });

  describe('GitHub events that build another commit than their pull request', () => {
    const defaultCommit = 'e'.repeat(40);
    const onDefault = {
      ...github,
      GITHUB_SHA: defaultCommit,
      GITHUB_REF: 'refs/heads/main',
      GITHUB_EVENT_PATH: '/event.json',
    };
    const reference = { number: 17, head: { sha: HEAD, ref: 'feat/cart' }, base: { ref: 'main' } };

    it('reads the head and the number of a pull_request_target pull request', () => {
      const env = {
        ...onDefault,
        GITHUB_EVENT_NAME: 'pull_request_target',
        GITHUB_HEAD_REF: 'feat/cart',
        GITHUB_BASE_REF: 'main',
      };
      expect(detectSnapCiSource(env, payload({ pull_request: reference }))).toMatchObject({
        branch: 'feat/cart',
        headCommit: HEAD,
        pullRequestNumber: 17,
        baseBranch: 'main',
      });
      expect(detectSnapCiSource(env, () => 'not json')).not.toHaveProperty('headCommit');
    });

    it('reads the commit, branch and pull request of the run a workflow_run follows', () => {
      const env = { ...onDefault, GITHUB_EVENT_NAME: 'workflow_run' };
      const run = {
        head_sha: HEAD,
        head_branch: 'feat/cart',
        pull_requests: [reference],
        head_repository: { full_name: 'acme/shop', owner: { login: 'acme' } },
      };
      expect(detectSnapCiSource(env, payload({ workflow_run: run }))).toMatchObject({
        branch: 'feat/cart',
        headCommit: HEAD,
        pullRequestNumber: 17,
        baseBranch: 'main',
      });

      const push = detectSnapCiSource(
        env,
        payload({ workflow_run: { ...run, head_branch: 'main', pull_requests: [] } }),
      );
      expect(push).toMatchObject({ branch: 'main', headCommit: HEAD });
      expect(push).not.toHaveProperty('pullRequestNumber');
      expect(detectSnapCiSource(env, () => 'not json')).not.toHaveProperty('headCommit');
    });

    it('never takes the main branch of a fork for the default branch in a workflow_run', () => {
      const run = {
        head_sha: HEAD,
        head_branch: 'main',
        pull_requests: [],
        head_repository: { full_name: 'octocat/shop', owner: { login: 'octocat' } },
      };
      expect(
        detectSnapCiSource(
          { ...onDefault, GITHUB_EVENT_NAME: 'workflow_run' },
          payload({ workflow_run: run }),
        ).branch,
      ).toBe('octocat:main');
    });

    it('reads the commit, branch and pull request of a check_run', () => {
      const run = {
        head_sha: HEAD,
        check_suite: { head_branch: 'feat/cart' },
        pull_requests: [reference],
      };
      expect(
        detectSnapCiSource(
          { ...onDefault, GITHUB_EVENT_NAME: 'check_run' },
          payload({ check_run: run }),
        ),
      ).toMatchObject({
        branch: 'feat/cart',
        headCommit: HEAD,
        pullRequestNumber: 17,
        baseBranch: 'main',
      });
    });

    it.each(['deployment_status', 'deployment'])(
      'reads the commit of a %s, and the branch GitHub or the environment names',
      (event) => {
        const env = { ...onDefault, GITHUB_EVENT_NAME: event, GITHUB_SHA: HEAD };
        const deployed = (environment: string, production = false) =>
          payload({
            repository: { default_branch: 'main' },
            deployment: { sha: HEAD, environment, production_environment: production },
          });

        expect(
          detectSnapCiSource({ ...env, GITHUB_REF_NAME: 'feat/cart' }, deployed('Preview')),
        ).toMatchObject({ headCommit: HEAD, branch: 'feat/cart', defaultBranch: 'main' });
        const bySha = { ...env, GITHUB_REF: '', GITHUB_REF_NAME: '' };
        const preview = detectSnapCiSource(bySha, deployed('Preview'));
        expect(preview).toMatchObject({ headCommit: HEAD, fallbackBranch: 'deployment/Preview' });
        expect(preview).not.toHaveProperty('branch');
        const production = detectSnapCiSource(bySha, deployed('Production', true));
        expect(production).toMatchObject({
          fallbackBranch: 'deployment/Production',
          deploysDefault: true,
        });
        expect(preview).not.toHaveProperty('deploysDefault');
        expect(detectSnapCiSource(bySha, deployed('main')).fallbackBranch).toBe('deployment/main');
      },
    );

    it('reads the SHA-256 commit a repository_dispatch names', () => {
      const env = { ...onDefault, GITHUB_EVENT_NAME: 'repository_dispatch' };
      const git = { sha: 'c'.repeat(64), ref: 'feat/cart' };
      expect(detectSnapCiSource(env, payload({ client_payload: { git } }))).toMatchObject({
        headCommit: git.sha,
        branch: 'feat/cart',
      });
    });

    it('reads the commit and the branch the payload of a repository_dispatch names, else its own', () => {
      const env = { ...onDefault, GITHUB_EVENT_NAME: 'repository_dispatch' };
      expect(
        detectSnapCiSource(
          env,
          payload({
            action: 'vercel.deployment.success',
            client_payload: { git: { sha: HEAD, ref: 'feat/cart' } },
          }),
        ),
      ).toMatchObject({ headCommit: HEAD, branch: 'feat/cart' });
      expect(
        detectSnapCiSource(env, payload({ action: 'nightly', client_payload: {} })),
      ).toMatchObject({ headCommit: defaultCommit, branch: 'main' });
      expect(
        detectSnapCiSource(env, payload({ client_payload: { git: { sha: 'abc', ref: 'x' } } })),
      ).toMatchObject({ headCommit: defaultCommit, branch: 'main' });
    });

    it.each([
      ['the full ref of a branch', 'refs/heads/feat/cart', 'feat/cart'],
      ['no ref', undefined, undefined],
      ['a tag', 'refs/tags/v1', undefined],
      ['the commit itself', HEAD, undefined],
    ])('never names the default branch for a dispatched commit with %s', (_case, ref, branch) => {
      const source = detectSnapCiSource(
        { ...onDefault, GITHUB_EVENT_NAME: 'repository_dispatch' },
        payload({ client_payload: { git: { sha: HEAD, ref } } }),
      );
      expect(source.headCommit).toBe(HEAD);
      expect(source.branch).toBe(branch);
    });

    it('keeps the queue commit of a merge_group, with its base branch and pull request', () => {
      expect(
        detectSnapCiSource(
          {
            ...github,
            GITHUB_EVENT_NAME: 'merge_group',
            GITHUB_SHA: MERGE,
            GITHUB_REF_NAME: `gh-readonly-queue/main/pr-17-${HEAD}`,
          },
          payload({}),
        ),
      ).toMatchObject({ headCommit: MERGE, baseBranch: 'main', pullRequestNumber: 17 });
    });
  });

  it('lets PROBARA_SNAP_BASE_BRANCH and PROBARA_SNAP_PULL_REQUEST win over the detected ones', () => {
    const env = {
      ...pullRequest,
      PROBARA_SNAP_BASE_BRANCH: 'release',
      PROBARA_SNAP_PULL_REQUEST: '40',
    };
    expect(detectSnapCiSource(env, event)).toMatchObject({
      baseBranch: 'release',
      pullRequestNumber: 40,
    });
    expect(
      detectSnapCiSource({ ...pullRequest, PROBARA_SNAP_PULL_REQUEST: 'false' }, event),
    ).not.toHaveProperty('pullRequestNumber');
  });
});
