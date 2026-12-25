import { describe, expect, it } from 'vitest';
import { detectCiContext } from './ci-context.js';

const HEAD = 'b'.repeat(40);
const MERGE = 'c'.repeat(40);
const sourceOf = (env: Record<string, string>, file = '') =>
  detectCiContext(env, () => file).source;

describe('detectCiContext', () => {
  it('says a developer machine is no CI', () => {
    expect(detectCiContext({ PATH: '/usr/bin' })).toEqual({ source: { ci: false } });
    expect(sourceOf({ CI: 'false' })).toEqual({ ci: false });
  });

  it('names an unknown provider other', () => {
    expect(sourceOf({ CI: 'true' })).toEqual({ provider: 'other', ci: true });
    expect(sourceOf({ CONTINUOUS_INTEGRATION: '1' })).toEqual({ provider: 'other', ci: true });
  });

  describe('GitHub Actions', () => {
    const push = {
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_REF_NAME: 'main',
      GITHUB_SHA: MERGE,
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: 'acme/shop',
      GITHUB_ACTOR: 'octocat',
      GITHUB_WORKFLOW: 'CI',
      GITHUB_RUN_ID: '9876',
      GITHUB_RUN_NUMBER: '42',
      GITHUB_RUN_ATTEMPT: '2',
      GITHUB_JOB: 'e2e',
    };

    it('reads a push', () => {
      expect(detectCiContext(push)).toEqual({
        buildName: 'CI #42',
        source: {
          provider: 'github_actions',
          ci: true,
          branch: 'main',
          commit: MERGE,
          repository: 'acme/shop',
          commitAuthor: 'octocat',
          workflow: 'CI',
          ciRunId: '9876',
          ciRunAttempt: 2,
          ciJob: 'e2e',
          ciJobUrl: 'https://github.com/acme/shop/actions/runs/9876/attempts/2',
          buildUrl: 'https://github.com/acme/shop/actions/runs/9876',
        },
      });
    });

    it('links the job of Depot CI, which has the variables of GitHub and a run GitHub does not', () => {
      const job = 'https://depot.dev/orgs/acme/workflows/w1?job=j1';
      expect(sourceOf({ ...push, DEPOT_JOB_URL: job })).toEqual({
        ...sourceOf(push),
        ciJobUrl: job,
        buildUrl: job,
      });
    });

    it('keeps the pages of GitHub for a job of GitHub Actions on a Depot runner', () => {
      expect(sourceOf({ ...push, RUNNER_NAME: 'depot-ubuntu-latest' })).toMatchObject(
        sourceOf(push),
      );
    });

    const pullRequest = {
      ...push,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: '/event.json',
      GITHUB_REF: 'refs/pull/17/merge',
      GITHUB_REF_NAME: '17/merge',
      GITHUB_HEAD_REF: 'feat/cart',
    };
    const event = JSON.stringify({
      pull_request: {
        number: 17,
        html_url: 'https://github.com/acme/shop/pull/17',
        head: { sha: HEAD, ref: 'feat/cart' },
      },
    });

    it('reports the head commit and branch of a pull request, not the merge commit', () => {
      expect(sourceOf(pullRequest, event)).toMatchObject({
        commit: HEAD,
        branch: 'feat/cart',
        pullRequestNumber: 17,
        pullRequestUrl: 'https://github.com/acme/shop/pull/17',
      });
    });

    it('reads the pull request of a pull_request_target event, whose ref is the base branch', () => {
      expect(
        sourceOf(
          {
            ...pullRequest,
            GITHUB_EVENT_NAME: 'pull_request_target',
            GITHUB_REF: 'refs/heads/main',
            GITHUB_REF_NAME: 'main',
          },
          event,
        ),
      ).toMatchObject({ commit: HEAD, branch: 'feat/cart', pullRequestNumber: 17 });
    });

    it('keeps what the variables say when the payload cannot be read', () => {
      expect(sourceOf(pullRequest, 'not json')).toMatchObject({
        commit: MERGE,
        branch: 'feat/cart',
        pullRequestNumber: 17,
        pullRequestUrl: 'https://github.com/acme/shop/pull/17',
      });
    });
  });

  it('reads a GitLab merged results pipeline', () => {
    expect(
      sourceOf({
        GITLAB_CI: 'true',
        CI_COMMIT_REF_NAME: 'feat/cart',
        CI_COMMIT_SHA: MERGE,
        CI_COMMIT_AUTHOR: 'Ana Ruiz <ana@example.com>',
        CI_MERGE_REQUEST_IID: '8',
        CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'feat/cart',
        CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: HEAD,
        CI_MERGE_REQUEST_PROJECT_URL: 'https://gitlab.com/platform/web/shop',
        CI_PROJECT_PATH: 'platform/web/shop',
        CI_PIPELINE_ID: '4521',
        CI_PIPELINE_URL: 'https://gitlab.com/platform/web/shop/-/pipelines/4521',
        CI_JOB_NAME: 'e2e 2/3',
        CI_JOB_URL: 'https://gitlab.com/platform/web/shop/-/jobs/99',
        CI_NODE_INDEX: '2',
        CI_NODE_TOTAL: '3',
      }),
    ).toEqual({
      provider: 'gitlab_ci',
      ci: true,
      branch: 'feat/cart',
      commit: HEAD,
      commitAuthor: 'Ana Ruiz',
      repository: 'platform/web/shop',
      pullRequestNumber: 8,
      pullRequestUrl: 'https://gitlab.com/platform/web/shop/-/merge_requests/8',
      ciRunId: '4521',
      ciJob: 'e2e',
      ciJobUrl: 'https://gitlab.com/platform/web/shop/-/jobs/99',
      shard: '2/3',
      buildUrl: 'https://gitlab.com/platform/web/shop/-/pipelines/4521',
    });
  });

  it('reads CircleCI', () => {
    expect(
      sourceOf({
        CIRCLECI: 'true',
        CIRCLE_BRANCH: 'feat/cart',
        CIRCLE_SHA1: HEAD,
        CIRCLE_REPOSITORY_URL: 'git@github.com:acme/shop.git',
        CIRCLE_USERNAME: 'octocat',
        CIRCLE_PULL_REQUEST: 'https://github.com/acme/shop/pull/17',
        CIRCLE_WORKFLOW_ID: 'f3a1',
        CIRCLE_JOB: 'e2e',
        CIRCLE_BUILD_URL: 'https://circleci.com/gh/acme/shop/77',
        CIRCLE_NODE_INDEX: '0',
        CIRCLE_NODE_TOTAL: '4',
      }),
    ).toEqual({
      provider: 'circleci',
      ci: true,
      branch: 'feat/cart',
      commit: HEAD,
      commitAuthor: 'octocat',
      repository: 'acme/shop',
      pullRequestNumber: 17,
      pullRequestUrl: 'https://github.com/acme/shop/pull/17',
      ciRunId: 'f3a1',
      ciJob: 'e2e',
      ciJobUrl: 'https://circleci.com/gh/acme/shop/77',
      shard: '1/4',
      buildUrl: 'https://circleci.com/gh/acme/shop/77',
    });
  });

  it('reads the pull request of Azure Repos, and never the user of the repository URL', () => {
    expect(
      sourceOf({
        TF_BUILD: 'True',
        BUILD_SOURCEBRANCH: 'refs/pull/9/merge',
        BUILD_SOURCEVERSION: MERGE,
        BUILD_REPOSITORY_URI: 'https://acme@dev.azure.com/acme/Shop/_git/web',
        BUILD_DEFINITIONNAME: 'shop-ci',
        BUILD_BUILDID: '301',
        BUILD_REQUESTEDFOR: 'Ana Ruiz',
        SYSTEM_COLLECTIONURI: 'https://dev.azure.com/acme/',
        SYSTEM_TEAMPROJECT: 'Shop',
        SYSTEM_PULLREQUEST_PULLREQUESTID: '9',
        SYSTEM_PULLREQUEST_SOURCEBRANCH: 'refs/heads/feat/cart',
        SYSTEM_PULLREQUEST_SOURCECOMMITID: HEAD,
        SYSTEM_JOBATTEMPT: '1',
        SYSTEM_PHASENAME: 'e2e',
        SYSTEM_JOBID: 'ab-1',
        SYSTEM_JOBPOSITIONINPHASE: '1',
        SYSTEM_TOTALJOBSINPHASE: '1',
      }),
    ).toEqual({
      provider: 'azure_pipelines',
      ci: true,
      branch: 'feat/cart',
      commit: HEAD,
      commitAuthor: 'Ana Ruiz',
      repository: 'acme/Shop/web',
      pullRequestNumber: 9,
      pullRequestUrl: 'https://dev.azure.com/acme/Shop/_git/web/pullrequest/9',
      workflow: 'shop-ci',
      ciRunId: '301',
      ciRunAttempt: 1,
      ciJob: 'e2e',
      ciJobUrl: 'https://dev.azure.com/acme/Shop/_build/results?buildId=301&view=logs&j=ab-1',
      machine: 'ab-1',
      buildUrl: 'https://dev.azure.com/acme/Shop/_build/results?buildId=301',
    });
  });

  it('reads the source branch of a Jenkins multibranch pull request', () => {
    expect(
      sourceOf({
        JENKINS_URL: 'https://ci.acme.test/',
        BRANCH_NAME: 'PR-12',
        CHANGE_BRANCH: 'feat/cart',
        CHANGE_ID: '12',
        CHANGE_URL: 'https://github.com/acme/shop/pull/12',
        CHANGE_AUTHOR: 'ana',
        GIT_COMMIT: HEAD,
        GIT_URL: 'https://user:s3cret@github.com/acme/shop.git',
        JOB_NAME: 'web/shop/PR-12',
        BUILD_NUMBER: '8',
        BUILD_TAG: 'jenkins-web-shop-PR-12-8',
        BUILD_URL: 'https://ci.acme.test/job/shop/8/',
        STAGE_NAME: 'E2E',
      }),
    ).toEqual({
      provider: 'jenkins',
      ci: true,
      branch: 'feat/cart',
      commit: HEAD,
      commitAuthor: 'ana',
      repository: 'acme/shop',
      pullRequestNumber: 12,
      pullRequestUrl: 'https://github.com/acme/shop/pull/12',
      workflow: 'web/shop',
      ciRunId: 'jenkins-web-shop-PR-12-8',
      ciJob: 'E2E',
      ciJobUrl: 'https://ci.acme.test/job/shop/8/',
      buildUrl: 'https://ci.acme.test/job/shop/8/',
    });
  });

  it('reads Bitbucket Pipelines', () => {
    expect(
      sourceOf({
        BITBUCKET_BUILD_NUMBER: '15',
        BITBUCKET_BRANCH: 'feat/cart',
        BITBUCKET_COMMIT: HEAD,
        BITBUCKET_REPO_FULL_NAME: 'acme/shop',
        BITBUCKET_PR_ID: '4',
        BITBUCKET_PIPELINE_UUID: '{ab-1}',
        BITBUCKET_STEP_UUID: '{cd-2}',
        BITBUCKET_PARALLEL_STEP: '1',
        BITBUCKET_PARALLEL_STEP_COUNT: '3',
      }),
    ).toEqual({
      provider: 'bitbucket_pipelines',
      ci: true,
      branch: 'feat/cart',
      commit: HEAD,
      repository: 'acme/shop',
      pullRequestNumber: 4,
      pullRequestUrl: 'https://bitbucket.org/acme/shop/pull-requests/4',
      ciRunId: '{ab-1}',
      ciJobUrl: 'https://bitbucket.org/acme/shop/pipelines/results/15/steps/%7Bcd-2%7D',
      machine: '{cd-2}',
      shard: '2/3',
      buildUrl: 'https://bitbucket.org/acme/shop/pipelines/results/15',
    });
  });

  it('reads Buildkite, leaving a HEAD commit to git', () => {
    expect(
      sourceOf({
        BUILDKITE: 'true',
        BUILDKITE_BRANCH: 'main',
        BUILDKITE_COMMIT: 'HEAD',
        BUILDKITE_REPO: 'git@github.com:acme/shop.git',
        BUILDKITE_BUILD_AUTHOR: 'Ana Ruiz',
        BUILDKITE_PULL_REQUEST: 'false',
        BUILDKITE_PIPELINE_SLUG: 'shop',
        BUILDKITE_BUILD_ID: '0190-ab',
        BUILDKITE_BUILD_URL: 'https://buildkite.com/acme/shop/builds/4',
        BUILDKITE_JOB_ID: 'job-1',
        BUILDKITE_LABEL: 'E2E',
        BUILDKITE_RETRY_COUNT: '1',
        BUILDKITE_PARALLEL_JOB: '0',
        BUILDKITE_PARALLEL_JOB_COUNT: '2',
      }),
    ).toEqual({
      provider: 'buildkite',
      ci: true,
      branch: 'main',
      commitAuthor: 'Ana Ruiz',
      repository: 'acme/shop',
      workflow: 'shop',
      ciRunId: '0190-ab',
      ciRunAttempt: 2,
      ciJob: 'E2E',
      ciJobUrl: 'https://buildkite.com/acme/shop/builds/4#job-1',
      machine: 'job-1',
      shard: '1/2',
      buildUrl: 'https://buildkite.com/acme/shop/builds/4',
    });
  });

  it('reads the head of a Travis CI pull request', () => {
    expect(
      detectCiContext({
        CI: 'true',
        TRAVIS: 'true',
        TRAVIS_BRANCH: 'main',
        TRAVIS_COMMIT: MERGE,
        TRAVIS_PULL_REQUEST: '17',
        TRAVIS_PULL_REQUEST_BRANCH: 'feat/cart',
        TRAVIS_PULL_REQUEST_SHA: HEAD,
        TRAVIS_REPO_SLUG: 'acme/shop',
        TRAVIS_BUILD_ID: '500',
        TRAVIS_BUILD_NUMBER: '42',
        TRAVIS_BUILD_WEB_URL: 'https://app.travis-ci.com/acme/shop/builds/500',
        TRAVIS_JOB_NAME: 'e2e',
        TRAVIS_JOB_WEB_URL: 'https://app.travis-ci.com/acme/shop/jobs/501',
      }),
    ).toEqual({
      buildName: 'shop #42',
      source: {
        provider: 'travis_ci',
        ci: true,
        branch: 'feat/cart',
        commit: HEAD,
        repository: 'acme/shop',
        pullRequestNumber: 17,
        pullRequestUrl: 'https://github.com/acme/shop/pull/17',
        ciRunId: '500',
        ciJob: 'e2e',
        ciJobUrl: 'https://app.travis-ci.com/acme/shop/jobs/501',
        buildUrl: 'https://app.travis-ci.com/acme/shop/builds/500',
      },
    });
  });

  it.each([
    [
      'teamcity',
      {
        TEAMCITY_VERSION: '2026.1',
        BUILD_VCS_NUMBER: HEAD,
        BUILD_NUMBER: '31',
        TEAMCITY_PROJECT_NAME: 'Shop',
        TEAMCITY_BUILDCONF_NAME: 'E2E',
      },
      { commit: HEAD, workflow: 'Shop', ciJob: 'E2E', ciRunId: '31' },
    ],
    [
      'aws_codebuild',
      {
        CODEBUILD_BUILD_ID: 'shop-e2e:0a1b',
        CODEBUILD_SOURCE_REPO_URL: 'https://github.com/acme/shop.git',
        CODEBUILD_RESOLVED_SOURCE_VERSION: HEAD,
        CODEBUILD_WEBHOOK_HEAD_REF: 'refs/heads/feat/cart',
        CODEBUILD_WEBHOOK_TRIGGER: 'pr/17',
      },
      {
        branch: 'feat/cart',
        commit: HEAD,
        repository: 'acme/shop',
        pullRequestNumber: 17,
        pullRequestUrl: 'https://github.com/acme/shop/pull/17',
        workflow: 'shop-e2e',
        ciRunId: '0a1b',
      },
    ],
    [
      'google_cloud_build',
      {
        BUILDER_OUTPUT: '/builder/outputs',
        BUILD_ID: 'aa-bb',
        PROJECT_ID: 'acme',
        COMMIT_SHA: HEAD,
        BRANCH_NAME: 'main',
        REPO_FULL_NAME: 'acme/shop',
        TRIGGER_NAME: 'e2e',
      },
      {
        branch: 'main',
        commit: HEAD,
        repository: 'acme/shop',
        workflow: 'e2e',
        ciRunId: 'aa-bb',
        buildUrl: 'https://console.cloud.google.com/cloud-build/builds/aa-bb?project=acme',
      },
    ],
    [
      'drone',
      {
        DRONE: 'true',
        DRONE_REPO: 'acme/shop',
        DRONE_GIT_HTTP_URL: 'https://github.com/acme/shop.git',
        DRONE_BRANCH: 'main',
        DRONE_SOURCE_BRANCH: 'feat/cart',
        DRONE_COMMIT_SHA: HEAD,
        DRONE_PULL_REQUEST: '17',
        DRONE_BUILD_NUMBER: '6',
        DRONE_STAGE_NAME: 'default',
        DRONE_STEP_NAME: 'e2e',
      },
      {
        branch: 'feat/cart',
        commit: HEAD,
        repository: 'acme/shop',
        pullRequestNumber: 17,
        pullRequestUrl: 'https://github.com/acme/shop/pull/17',
        workflow: 'default',
        ciRunId: '6',
        ciJob: 'e2e',
      },
    ],
    [
      'semaphore',
      {
        SEMAPHORE: 'true',
        SEMAPHORE_GIT_BRANCH: 'main',
        SEMAPHORE_GIT_WORKING_BRANCH: 'feat/cart',
        SEMAPHORE_GIT_SHA: MERGE,
        SEMAPHORE_GIT_PR_SHA: HEAD,
        SEMAPHORE_GIT_PR_NUMBER: '17',
        SEMAPHORE_GIT_REPO_SLUG: 'acme/shop',
        SEMAPHORE_ORGANIZATION_URL: 'https://acme.semaphoreci.com',
        SEMAPHORE_PROJECT_NAME: 'shop',
        SEMAPHORE_WORKFLOW_ID: 'w-1',
        SEMAPHORE_JOB_ID: 'j-1',
        SEMAPHORE_JOB_NAME: 'E2E - 2/3',
        SEMAPHORE_JOB_INDEX: '2',
        SEMAPHORE_JOB_COUNT: '3',
      },
      {
        branch: 'feat/cart',
        commit: HEAD,
        repository: 'acme/shop',
        pullRequestNumber: 17,
        workflow: 'shop',
        ciRunId: 'w-1',
        ciJob: 'E2E',
        shard: '2/3',
        buildUrl: 'https://acme.semaphoreci.com/workflows/w-1',
        ciJobUrl: 'https://acme.semaphoreci.com/jobs/j-1',
      },
    ],
  ])('reads %s', (provider, env, expected) => {
    expect(sourceOf({ CI: 'true', ...env })).toEqual({ provider, ci: true, ...expected });
  });

  it('reads Bamboo, whose runs are those of a plan', () => {
    const pullRequest = {
      bamboo_buildNumber: '42',
      bamboo_planKey: 'SHOP-WEB7',
      bamboo_planName: 'Shop - Web - feat-cart',
      bamboo_buildResultKey: 'SHOP-WEB7-E2E-42',
      bamboo_buildResultsUrl: 'https://bamboo.acme.test/browse/SHOP-WEB7-E2E-42',
      bamboo_shortJobName: 'E2E',
      bamboo_planRepository_branch: 'main',
      bamboo_planRepository_revision: HEAD,
      bamboo_planRepository_repositoryUrl: 'https://x-token:secret@github.com/acme/shop.git',
      bamboo_repository_pr_key: '17',
      bamboo_repository_pr_sourceBranch: 'feat/cart',
    };
    expect(detectCiContext(pullRequest)).toEqual({
      buildName: 'Shop - Web - feat-cart #42',
      source: {
        provider: 'bamboo',
        ci: true,
        branch: 'feat/cart',
        commit: HEAD,
        repository: 'acme/shop',
        pullRequestNumber: 17,
        pullRequestUrl: 'https://github.com/acme/shop/pull/17',
        workflow: 'Shop - Web - feat-cart',
        ciRunId: 'SHOP-WEB7-42',
        ciJob: 'E2E',
        machine: 'SHOP-WEB7-E2E-42',
        buildUrl: 'https://bamboo.acme.test/browse/SHOP-WEB7-42',
        ciJobUrl: 'https://bamboo.acme.test/browse/SHOP-WEB7-E2E-42',
      },
    });
    expect(
      sourceOf({
        bamboo_buildNumber: '3',
        bamboo_planRepository_branchName: 'main',
        bamboo_resultsUrl: 'https://bamboo.acme.test/browse/X',
      }),
    ).toEqual({
      provider: 'bamboo',
      ci: true,
      branch: 'main',
      buildUrl: 'https://bamboo.acme.test/browse/X',
      ciJobUrl: 'https://bamboo.acme.test/browse/X',
    });
  });

  it('reads Evergreen, which only names the task', () => {
    const task = (id: string) => sourceOf({ EVR_TASK_ID: id });
    const mainline = `shop_ubuntu_unit_tests_${HEAD}_26_01_31_09_08_07`;
    expect(task(mainline)).toEqual({
      provider: 'evergreen',
      ci: true,
      commit: HEAD,
      ciRunId: `${HEAD}_26_01_31_09_08_07`,
      ciJob: 'shop_ubuntu_unit_tests',
      machine: mainline,
    });
    const patch = `shop_ubuntu_unit_tests_patch_${MERGE}_697dc3a1b2c3d4e5f6071829_26_01_31_09_08_07`;
    expect(task(patch)).toEqual({
      provider: 'evergreen',
      ci: true,
      ciRunId: '697dc3a1b2c3d4e5f6071829',
      ciJob: 'shop_ubuntu_unit_tests',
      machine: patch,
    });
    expect(task('another-form')).toEqual({
      provider: 'evergreen',
      ci: true,
      machine: 'another-form',
    });
  });

  it('lets the PROBARA variables override every field', () => {
    expect(
      sourceOf({
        CI: 'true',
        PROBARA_CI: 'false',
        PROBARA_CI_PROVIDER: 'jenkins',
        PROBARA_REPOSITORY: 'acme/shop',
        PROBARA_BRANCH: 'release',
        PROBARA_COMMIT: 'abc1234',
        PROBARA_COMMIT_AUTHOR: 'Ana',
        PROBARA_PULL_REQUEST_NUMBER: '3',
        PROBARA_PULL_REQUEST_URL: 'https://git.acme.test/pr/3',
        PROBARA_WORKFLOW: 'nightly',
        PROBARA_CI_RUN_ID: '77',
        PROBARA_CI_RUN_ATTEMPT: '2',
        PROBARA_CI_JOB: 'e2e',
        PROBARA_CI_JOB_URL: 'https://ci.acme.test/77',
        PROBARA_SHARD: '1/2',
        PROBARA_MACHINE: 'mac-mini-3',
        PROBARA_BUILD_URL: 'https://ci.acme.test/builds/77',
      }),
    ).toEqual({
      ci: false,
      provider: 'jenkins',
      repository: 'acme/shop',
      branch: 'release',
      commit: 'abc1234',
      commitAuthor: 'Ana',
      pullRequestNumber: 3,
      pullRequestUrl: 'https://git.acme.test/pr/3',
      workflow: 'nightly',
      ciRunId: '77',
      ciRunAttempt: 2,
      ciJob: 'e2e',
      ciJobUrl: 'https://ci.acme.test/77',
      shard: '1/2',
      machine: 'mac-mini-3',
      buildUrl: 'https://ci.acme.test/builds/77',
    });
  });

  it.each<[string, Record<string, string>, string | undefined]>([
    [
      'GitHub Actions',
      { GITHUB_ACTIONS: 'true', RUNNER_TRACKING_ID: 'github_ab-1', RUNNER_NAME: 'r' },
      'github_ab-1',
    ],
    ['a runner without a tracking id', { GITHUB_ACTIONS: 'true', RUNNER_NAME: 'mac-3' }, 'mac-3'],
    ['GitLab CI', { GITLAB_CI: 'true', CI_JOB_ID: '99' }, '99'],
    ['CircleCI', { CIRCLECI: 'true', CIRCLE_WORKFLOW_JOB_ID: 'ab-2' }, 'ab-2'],
    ['Azure Pipelines', { TF_BUILD: 'True', SYSTEM_JOBID: 'ab-3' }, 'ab-3'],
    ['Buildkite', { BUILDKITE: 'true', BUILDKITE_JOB_ID: 'ab-4' }, 'ab-4'],
    [
      'Jenkins',
      { JENKINS_URL: 'https://ci', NODE_NAME: 'linux-1', BUILD_TAG: 'jenkins-shop-8' },
      'linux-1 jenkins-shop-8',
    ],
    [
      'Jenkins without its node',
      { JENKINS_URL: 'https://ci', BUILD_TAG: 'jenkins-shop-8' },
      undefined,
    ],
    [
      'Bitbucket Pipelines',
      { BITBUCKET_BUILD_NUMBER: '7', BITBUCKET_STEP_UUID: '{ab-5}' },
      '{ab-5}',
    ],
    ['another CI', { TRAVIS: 'true', RUNNER_NAME: 'x' }, undefined],
  ])('names the machine of the job in %s', (_name, env, machine) => {
    expect(sourceOf({ CI: 'true', ...env }).machine).toBe(machine);
  });

  it('sends the digest of a machine too long to send', () => {
    const env = (tag: string) => ({ JENKINS_URL: 'https://ci', NODE_NAME: 'n', BUILD_TAG: tag });
    const [one, two] = ['a', 'b'].map((end) => sourceOf(env('x'.repeat(200) + end)).machine);
    expect(one).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(one).not.toBe(two);
  });
});
