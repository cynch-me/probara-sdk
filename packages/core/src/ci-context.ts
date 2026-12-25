/**
 * Everything the CI tells about the job a reporter runs in: what {@link detectCiSource} reads
 * (provider, branch, commit, build), plus the repository, the pull request, the workflow, the job
 * and the shard, for every provider Probara names. A pull request build reports the head commit and
 * the head branch of the pull request, never the temporary merge commit the CI checks out: that is
 * the commit the results are compared by.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { detectCiSource, envReader, type CiInfo, type ReadTextFile } from './ci.js';
import { repositoryOf } from './git.js';
import { MAX_UPLOAD_MACHINE_LENGTH } from './limits.js';
import type { CiSource, RunSourceProvider } from './source.js';

type Env = Readonly<Record<string, string | undefined>>;
type Read = (name: string) => string | undefined;
type Fields = Omit<CiSource, 'provider' | 'ci'>;
/** The fields a provider reads, `undefined` when its variables are missing. */
type Detected = { [field in keyof Fields]?: Fields[field] | undefined };

/** What the environment tells about the CI job, and whether there is a CI at all. */
export interface CiContext {
  source: CiSource & { ci: boolean };
  /** A readable build name such as `CI #42`, the default run name. */
  buildName?: string;
}

function positiveInteger(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** `text` built from `values`, or `undefined` when any is missing. */
function join(
  values: readonly (string | number | undefined)[],
  text: (...values: string[]) => string,
): string | undefined {
  return values.includes(undefined) ? undefined : text(...values.map(String));
}

/** `2/5` from an index and a total, when the job is really split. */
function shardOf(
  index: string | undefined,
  total: string | undefined,
  first: 0 | 1,
): string | undefined {
  const count = positiveInteger(total);
  if (count === undefined || count < 2 || index === undefined || !/^\d+$/.test(index)) {
    return undefined;
  }
  return `${Number(index) + 1 - first}/${count}`;
}

function branchOf(ref: string | undefined): string | undefined {
  return ref?.startsWith('refs/tags/') === true ? undefined : ref?.replace(/^refs\/heads\//, '');
}

/** The name of `Ana Ruiz <ana@example.com>`, never the email. */
function authorName(author: string | undefined): string | undefined {
  const name = author?.replace(/\s*<[^>]*>\s*$/, '').trim();
  return name === '' || name?.includes('@') === true ? undefined : name;
}

/** The page of a pull request of a repository hosted where its URL says; else `undefined`. */
function pullRequestPage(
  repositoryUrl: string | undefined,
  number: number | undefined,
): string | undefined {
  const repository = repositoryOf(repositoryUrl);
  if (repository === undefined || number === undefined) return undefined;
  if (/github\.com[/:]/i.test(repositoryUrl ?? '')) {
    return `https://github.com/${repository}/pull/${number}`;
  }
  if (/bitbucket\.org[/:]/i.test(repositoryUrl ?? '')) {
    return `https://bitbucket.org/${repository}/pull-requests/${number}`;
  }
  if (/gitlab\.com[/:]/i.test(repositoryUrl ?? '')) {
    return `https://gitlab.com/${repository}/-/merge_requests/${number}`;
  }
  return undefined;
}

/** The pull request of a GitHub event payload. */
interface GitHubPullRequest {
  number?: unknown;
  html_url?: unknown;
  head?: { sha?: unknown; ref?: unknown } | null;
}

function gitHubPullRequest(read: Read, readFile: ReadTextFile): GitHubPullRequest {
  const path = read('GITHUB_EVENT_PATH');
  if (path === undefined || read('GITHUB_EVENT_NAME')?.startsWith('pull_request') !== true) {
    return {};
  }
  try {
    const event = JSON.parse(readFile(path)) as { pull_request?: GitHubPullRequest | null } | null;
    return event?.pull_request ?? {};
  } catch {
    // No payload to read: the variables still name the branch and, on a merge ref, the number.
    return {};
  }
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** What each provider of {@link detectCiSource} adds to the branch, commit and build it reads. */
const DETAILS: Readonly<
  Record<
    string,
    {
      provider: RunSourceProvider;
      read(read: Read, base: CiInfo, readFile: ReadTextFile): Detected;
    }
  >
> = {
  'github-actions': {
    provider: 'github_actions',
    read(read, base, readFile) {
      const event = gitHubPullRequest(read, readFile);
      const number = typeof event.number === 'number' ? event.number : base.pullRequestNumber;
      const server = read('GITHUB_SERVER_URL');
      const repository = read('GITHUB_REPOSITORY');
      const job = positiveInteger(read('JOB_CHECK_RUN_ID'));
      // Depot CI runs GitHub workflows with GitHub's variables, but its runs have no page on GitHub.
      const depotJob = read('DEPOT_JOB_URL');
      return {
        buildUrl: depotJob ?? base.buildUrl,
        branch: textOf(event.head?.ref),
        commit: textOf(event.head?.sha),
        repository,
        commitAuthor: read('GITHUB_ACTOR'),
        pullRequestNumber: number,
        pullRequestUrl:
          textOf(event.html_url) ??
          join([server, repository, number], (host, name, id) => `${host}/${name}/pull/${id}`),
        workflow: read('GITHUB_WORKFLOW'),
        ciRunId: read('GITHUB_RUN_ID'),
        ciRunAttempt: base.ciRunAttempt,
        ciJob: read('GITHUB_JOB'),
        ciJobUrl:
          depotJob ??
          join([base.buildUrl, job], (run, id) => `${run}/job/${id}`) ??
          join([base.buildUrl, base.ciRunAttempt], (run, id) => `${run}/attempts/${id}`) ??
          base.buildUrl,
      };
    },
  },
  gitlab: {
    provider: 'gitlab_ci',
    read(read) {
      const number = positiveInteger(read('CI_MERGE_REQUEST_IID'));
      return {
        // Set on a merged results pipeline only, whose CI_COMMIT_SHA is the temporary merge commit.
        commit: read('CI_MERGE_REQUEST_SOURCE_BRANCH_SHA'),
        repository: read('CI_PROJECT_PATH'),
        commitAuthor: authorName(read('CI_COMMIT_AUTHOR')),
        pullRequestNumber: number,
        pullRequestUrl: join(
          [read('CI_MERGE_REQUEST_PROJECT_URL') ?? read('CI_PROJECT_URL'), number],
          (project, id) => `${project}/-/merge_requests/${id}`,
        ),
        workflow: read('CI_PIPELINE_NAME'),
        ciRunId: read('CI_PIPELINE_ID'),
        // The name every parallel copy of the job shares: `e2e` of `e2e 1/3`.
        ciJob: read('CI_JOB_GROUP_NAME') ?? read('CI_JOB_NAME')?.replace(/ \d+\/\d+$/, ''),
        ciJobUrl: read('CI_JOB_URL'),
        shard: shardOf(read('CI_NODE_INDEX'), read('CI_NODE_TOTAL'), 1),
      };
    },
  },
  circleci: {
    provider: 'circleci',
    read(read, base) {
      const page = read('CIRCLE_PULL_REQUEST');
      return {
        repository:
          repositoryOf(read('CIRCLE_REPOSITORY_URL')) ??
          join(
            [read('CIRCLE_PROJECT_USERNAME'), read('CIRCLE_PROJECT_REPONAME')],
            (owner, name) => `${owner}/${name}`,
          ),
        commitAuthor: read('CIRCLE_USERNAME'),
        pullRequestNumber: positiveInteger(
          read('CIRCLE_PR_NUMBER') ?? /\/(\d+)\/?$/.exec(page ?? '')?.[1],
        ),
        pullRequestUrl: page,
        ciRunId: read('CIRCLE_WORKFLOW_ID'),
        ciJob: read('CIRCLE_JOB'),
        ciJobUrl: base.buildUrl,
        shard: shardOf(read('CIRCLE_NODE_INDEX'), read('CIRCLE_NODE_TOTAL'), 0),
      };
    },
  },
  'azure-pipelines': {
    provider: 'azure_pipelines',
    read(read, base) {
      const url = read('BUILD_REPOSITORY_URI');
      const number = positiveInteger(
        read('SYSTEM_PULLREQUEST_PULLREQUESTNUMBER') ?? read('SYSTEM_PULLREQUEST_PULLREQUESTID'),
      );
      const page = url?.replace(/^(https?:\/\/)[^/@]*@/i, '$1').replace(/\/+$/, '');
      return {
        commit: read('SYSTEM_PULLREQUEST_SOURCECOMMITID'),
        repository: repositoryOf(url),
        commitAuthor: authorName(read('BUILD_SOURCEVERSIONAUTHOR') ?? read('BUILD_REQUESTEDFOR')),
        pullRequestNumber: number,
        pullRequestUrl:
          pullRequestPage(url, number) ??
          (page?.includes('/_git/') === true
            ? join([page, number], (repository, id) => `${repository}/pullrequest/${id}`)
            : undefined),
        workflow: read('BUILD_DEFINITIONNAME'),
        ciRunId: read('BUILD_BUILDID'),
        ciRunAttempt: positiveInteger(read('SYSTEM_JOBATTEMPT')),
        // The job as the pipeline names it, without the leg of a matrix.
        ciJob: read('SYSTEM_PHASENAME') ?? read('SYSTEM_JOBNAME') ?? read('AGENT_JOBNAME'),
        ciJobUrl: join(
          [base.buildUrl, read('SYSTEM_JOBID')],
          (build, id) => `${build}&view=logs&j=${encodeURIComponent(id)}`,
        ),
        shard: shardOf(read('SYSTEM_JOBPOSITIONINPHASE'), read('SYSTEM_TOTALJOBSINPHASE'), 1),
      };
    },
  },
  jenkins: {
    provider: 'jenkins',
    read(read, base) {
      const branch = read('BRANCH_NAME');
      const job = read('JOB_NAME');
      const leaf = branch === undefined ? undefined : `/${encodeURIComponent(branch)}`;
      const tag = read('BUILD_TAG');
      return {
        // BRANCH_NAME is PR-12 on the build of a pull request.
        branch: read('CHANGE_BRANCH'),
        repository: repositoryOf(read('GIT_URL') ?? read('GIT_URL_1')),
        commitAuthor:
          read('CHANGE_AUTHOR_DISPLAY_NAME') ?? read('CHANGE_AUTHOR') ?? read('GIT_AUTHOR_NAME'),
        pullRequestNumber: positiveInteger(read('CHANGE_ID')),
        pullRequestUrl: read('CHANGE_URL'),
        // A multibranch job is named <job>/<branch>: the workflow is the job.
        workflow:
          leaf !== undefined && job?.endsWith(leaf) === true ? job.slice(0, -leaf.length) : job,
        ciRunId: tag !== undefined && tag.length <= 64 ? tag : read('BUILD_NUMBER'),
        ciJob: read('STAGE_NAME'),
        ciJobUrl: base.buildUrl,
      };
    },
  },
  bitbucket: {
    provider: 'bitbucket_pipelines',
    read(read, base) {
      const repository = read('BITBUCKET_REPO_FULL_NAME');
      const number = positiveInteger(read('BITBUCKET_PR_ID'));
      return {
        repository,
        pullRequestNumber: number,
        pullRequestUrl: join(
          [repository, number],
          (name, id) => `https://bitbucket.org/${name}/pull-requests/${id}`,
        ),
        ciRunId: read('BITBUCKET_PIPELINE_UUID'),
        ciRunAttempt: positiveInteger(read('BITBUCKET_STEP_RUN_NUMBER')),
        ciJobUrl: join(
          [base.buildUrl, read('BITBUCKET_STEP_UUID')],
          (build, step) => `${build}/steps/${encodeURIComponent(step)}`,
        ),
        shard: shardOf(read('BITBUCKET_PARALLEL_STEP'), read('BITBUCKET_PARALLEL_STEP_COUNT'), 0),
      };
    },
  },
  buildkite: {
    provider: 'buildkite',
    read(read, base) {
      const retries = read('BUILDKITE_RETRY_COUNT');
      const number = positiveInteger(read('BUILDKITE_PULL_REQUEST'));
      return {
        repository: repositoryOf(read('BUILDKITE_REPO')),
        commitAuthor: read('BUILDKITE_BUILD_AUTHOR') ?? read('BUILDKITE_BUILD_CREATOR'),
        pullRequestNumber: number,
        pullRequestUrl: pullRequestPage(read('BUILDKITE_REPO'), number),
        workflow: read('BUILDKITE_PIPELINE_SLUG'),
        ciRunId: read('BUILDKITE_BUILD_ID'),
        ciRunAttempt:
          retries !== undefined && /^\d+$/.test(retries) ? Number(retries) + 1 : undefined,
        ciJob: read('BUILDKITE_STEP_KEY') ?? read('BUILDKITE_LABEL'),
        ciJobUrl: join([base.buildUrl, read('BUILDKITE_JOB_ID')], (build, id) => `${build}#${id}`),
        shard: shardOf(read('BUILDKITE_PARALLEL_JOB'), read('BUILDKITE_PARALLEL_JOB_COUNT'), 0),
      };
    },
  },
};

interface OtherProvider {
  provider: RunSourceProvider;
  detect(read: Read): boolean;
  read(read: Read): Detected & { buildName?: string | undefined };
}

function numbered(name: string | undefined, number: string | undefined): string | undefined {
  return join([name, number], (label, id) => `${label} #${id}`);
}

/** The providers {@link detectCiSource} does not know. The first match wins. */
const OTHER_PROVIDERS: readonly OtherProvider[] = [
  {
    provider: 'travis_ci',
    detect: (read) => read('TRAVIS') === 'true',
    read(read) {
      const repository = read('TRAVIS_REPO_SLUG');
      const number = positiveInteger(read('TRAVIS_PULL_REQUEST'));
      return {
        branch:
          read('TRAVIS_PULL_REQUEST_BRANCH') ??
          (read('TRAVIS_TAG') === undefined ? read('TRAVIS_BRANCH') : undefined),
        commit: read('TRAVIS_PULL_REQUEST_SHA') ?? read('TRAVIS_COMMIT'),
        repository,
        pullRequestNumber: number,
        // Travis CI builds GitHub repositories unless it says otherwise.
        pullRequestUrl:
          (read('TRAVIS_VCS_PROVIDER') ?? 'GithubRepository') === 'GithubRepository'
            ? join([repository, number], (name, id) => `https://github.com/${name}/pull/${id}`)
            : undefined,
        buildUrl: read('TRAVIS_BUILD_WEB_URL'),
        ciRunId: read('TRAVIS_BUILD_ID'),
        ciJob: read('TRAVIS_JOB_NAME'),
        ciJobUrl: read('TRAVIS_JOB_WEB_URL'),
        buildName: numbered(repository?.split('/').at(-1), read('TRAVIS_BUILD_NUMBER')),
      };
    },
  },
  {
    provider: 'teamcity',
    detect: (read) => read('TEAMCITY_VERSION') !== undefined,
    read: (read) => ({
      commit: read('BUILD_VCS_NUMBER'),
      pullRequestNumber: positiveInteger(read('TEAMCITY_PULLREQUEST_NUMBER')),
      workflow: read('TEAMCITY_PROJECT_NAME'),
      ciJob: read('TEAMCITY_BUILDCONF_NAME'),
      ciRunId: read('BUILD_NUMBER'),
      buildUrl: read('BUILD_URL'),
      ciJobUrl: read('BUILD_URL'),
      buildName: numbered(read('TEAMCITY_BUILDCONF_NAME'), read('BUILD_NUMBER')),
    }),
  },
  {
    provider: 'aws_codebuild',
    detect: (read) => read('CODEBUILD_BUILD_ID') !== undefined,
    read(read) {
      const url = read('CODEBUILD_SOURCE_REPO_URL');
      const number = positiveInteger(
        /^pr\/(\d+)$/.exec(
          read('CODEBUILD_WEBHOOK_TRIGGER') ?? read('CODEBUILD_SOURCE_VERSION') ?? '',
        )?.[1],
      );
      const [project, build] = (read('CODEBUILD_BUILD_ID') ?? '').split(':');
      return {
        branch: branchOf(read('CODEBUILD_WEBHOOK_HEAD_REF')),
        commit: read('CODEBUILD_RESOLVED_SOURCE_VERSION'),
        repository: repositoryOf(url),
        pullRequestNumber: number,
        pullRequestUrl: pullRequestPage(url, number),
        workflow: project,
        ciRunId: build,
        buildUrl: read('CODEBUILD_BUILD_URL') ?? read('CODEBUILD_PUBLIC_BUILD_URL'),
        ciJobUrl: read('CODEBUILD_BUILD_URL') ?? read('CODEBUILD_PUBLIC_BUILD_URL'),
        buildName: numbered(project, read('CODEBUILD_BUILD_NUMBER')),
      };
    },
  },
  {
    // A step sees the substitutions of the build only when it maps them (automapSubstitutions).
    provider: 'google_cloud_build',
    detect: (read) => read('BUILDER_OUTPUT') !== undefined,
    read(read) {
      const url = read('REPO_URL') ?? read('_HEAD_REPO_URL');
      const repository = read('REPO_FULL_NAME') ?? repositoryOf(url);
      const number = positiveInteger(read('_PR_NUMBER'));
      return {
        branch:
          read('_HEAD_BRANCH') ??
          (read('TAG_NAME') === undefined ? read('BRANCH_NAME') : undefined),
        commit: read('COMMIT_SHA') ?? read('REVISION_ID'),
        repository,
        pullRequestNumber: number,
        pullRequestUrl: pullRequestPage(url, number),
        workflow: read('TRIGGER_NAME'),
        ciRunId: read('BUILD_ID'),
        buildUrl: join(
          [read('BUILD_ID'), read('PROJECT_ID')],
          (build, project) =>
            `https://console.cloud.google.com/cloud-build/builds${read('LOCATION') === undefined ? '' : `;region=${read('LOCATION') ?? ''}`}/${build}?project=${project}`,
        ),
        buildName: numbered(read('TRIGGER_NAME'), read('BUILD_ID')?.slice(0, 8)),
      };
    },
  },
  {
    provider: 'drone',
    detect: (read) => read('DRONE') === 'true',
    read(read) {
      const url = read('DRONE_GIT_HTTP_URL');
      const number = positiveInteger(read('DRONE_PULL_REQUEST'));
      return {
        branch:
          read('DRONE_SOURCE_BRANCH') ??
          (read('DRONE_TAG') === undefined ? read('DRONE_BRANCH') : undefined),
        commit: read('DRONE_COMMIT_SHA') ?? read('DRONE_COMMIT'),
        repository: read('DRONE_REPO'),
        commitAuthor: read('DRONE_COMMIT_AUTHOR_NAME') ?? read('DRONE_COMMIT_AUTHOR'),
        pullRequestNumber: number,
        pullRequestUrl: pullRequestPage(url, number),
        workflow: read('DRONE_STAGE_NAME'),
        ciRunId: read('DRONE_BUILD_NUMBER'),
        ciJob: read('DRONE_STEP_NAME'),
        buildUrl: read('DRONE_BUILD_LINK'),
        ciJobUrl: read('DRONE_BUILD_LINK'),
        buildName: numbered(read('DRONE_REPO_NAME'), read('DRONE_BUILD_NUMBER')),
      };
    },
  },
  {
    provider: 'semaphore',
    detect: (read) => read('SEMAPHORE') === 'true',
    read(read) {
      const url = read('SEMAPHORE_GIT_URL');
      const number = positiveInteger(read('SEMAPHORE_GIT_PR_NUMBER'));
      const organization = read('SEMAPHORE_ORGANIZATION_URL');
      return {
        // SEMAPHORE_GIT_BRANCH is the target of a pull request; the working branch is its source.
        branch:
          read('SEMAPHORE_GIT_WORKING_BRANCH') ??
          read('SEMAPHORE_GIT_PR_BRANCH') ??
          (read('SEMAPHORE_GIT_REF_TYPE') === 'tag' ? undefined : read('SEMAPHORE_GIT_BRANCH')),
        commit: read('SEMAPHORE_GIT_PR_SHA') ?? read('SEMAPHORE_GIT_SHA'),
        repository: read('SEMAPHORE_GIT_REPO_SLUG') ?? repositoryOf(url),
        commitAuthor: read('SEMAPHORE_GIT_COMMIT_AUTHOR'),
        pullRequestNumber: number,
        pullRequestUrl: pullRequestPage(url, number),
        workflow: read('SEMAPHORE_PROJECT_NAME'),
        ciRunId: read('SEMAPHORE_WORKFLOW_ID'),
        ciJob: read('SEMAPHORE_JOB_NAME')?.replace(/ - \d+\/\d+$/, ''),
        buildUrl: join(
          [organization, read('SEMAPHORE_WORKFLOW_ID')],
          (host, id) => `${host}/workflows/${id}`,
        ),
        ciJobUrl: join(
          [organization, read('SEMAPHORE_JOB_ID')],
          (host, id) => `${host}/jobs/${id}`,
        ),
        shard: shardOf(read('SEMAPHORE_JOB_INDEX'), read('SEMAPHORE_JOB_COUNT'), 1),
        buildName: numbered(read('SEMAPHORE_PROJECT_NAME'), read('SEMAPHORE_WORKFLOW_NUMBER')),
      };
    },
  },
  {
    provider: 'bamboo',
    detect: (read) => read('bamboo_buildNumber') !== undefined,
    read(read) {
      const url = read('bamboo_planRepository_repositoryUrl');
      const number = positiveInteger(read('bamboo_repository_pr_key'));
      const build = read('bamboo_buildNumber');
      const page = read('bamboo_buildResultsUrl') ?? read('bamboo_resultsUrl');
      const jobKey = read('bamboo_buildResultKey');
      // The build number counts the runs of one plan, which every job of a run shares.
      const run = join([read('bamboo_planKey'), build], (plan, id) => `${plan}-${id}`);
      return {
        branch:
          read('bamboo_repository_pr_sourceBranch') ??
          read('bamboo_planRepository_branch') ??
          read('bamboo_planRepository_branchName'),
        commit: read('bamboo_planRepository_revision'),
        repository: repositoryOf(url),
        pullRequestNumber: number,
        pullRequestUrl: pullRequestPage(url, number),
        workflow: read('bamboo_planName'),
        ciRunId: run,
        ciJob: read('bamboo_shortJobName'),
        buildUrl:
          run !== undefined && jobKey !== undefined && page?.endsWith(`/${jobKey}`) === true
            ? `${page.slice(0, -jobKey.length)}${run}`
            : page,
        ciJobUrl: page,
        buildName: numbered(read('bamboo_planName'), build),
      };
    },
  },
  {
    // A task only gets its own id.
    provider: 'evergreen',
    detect: (read) => read('EVR_TASK_ID') !== undefined,
    read(read) {
      const { job, patch, version, commit } =
        EVERGREEN_TASK.exec(read('EVR_TASK_ID') ?? '')?.groups ?? {};
      return { commit, ciRunId: patch ?? version, ciJob: job };
    },
  },
];

/** The version of an Evergreen task: a commit of the project, or a patch on top of one. */
const EVERGREEN_TASK =
  /^(?<job>.+)_(?:patch_[0-9a-f]{40}_(?<patch>[0-9a-f]{24})_\d\d(?:_\d\d){5}|(?<version>(?<commit>[0-9a-f]{40})_\d\d(?:_\d\d){5}))$/;

const FALSE = /^(?:false|0|no|off)$/i;
/** What tells one execution of a job from every other of its CI run, matrix legs included. */
const MACHINES: Readonly<Record<string, (read: Read) => string | undefined>> = {
  // A self-hosted runner without a tracking id still has a name of its own.
  github_actions: (read) => read('RUNNER_TRACKING_ID') ?? read('RUNNER_NAME'),
  gitlab_ci: (read) => read('CI_JOB_ID'),
  circleci: (read) => read('CIRCLE_WORKFLOW_JOB_ID'),
  azure_pipelines: (read) => read('SYSTEM_JOBID'),
  buildkite: (read) => read('BUILDKITE_JOB_ID'),
  // One build runs its stages on several nodes under one tag.
  jenkins: (read) =>
    join([read('NODE_NAME'), read('BUILD_TAG')], (node, build) => `${node} ${build}`),
  bitbucket_pipelines: (read) => read('BITBUCKET_STEP_UUID'),
  bamboo: (read) => read('bamboo_buildResultKey'),
  evergreen: (read) => read('EVR_TASK_ID'),
};

/** `value` as it is, or its digest when the server would not take it whole. */
function machineOf(value: string | undefined): string | undefined {
  if (value === undefined || value.length <= MAX_UPLOAD_MACHINE_LENGTH) return value;
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

const TRUE = /^(?:true|1|yes|on)$/i;

/** The `PROBARA_*` variables that override a detected field. */
const OVERRIDES: readonly (readonly [keyof CiSource, string])[] = [
  ['provider', 'PROBARA_CI_PROVIDER'],
  ['repository', 'PROBARA_REPOSITORY'],
  ['branch', 'PROBARA_BRANCH'],
  ['commit', 'PROBARA_COMMIT'],
  ['commitAuthor', 'PROBARA_COMMIT_AUTHOR'],
  ['pullRequestNumber', 'PROBARA_PULL_REQUEST_NUMBER'],
  ['pullRequestUrl', 'PROBARA_PULL_REQUEST_URL'],
  ['workflow', 'PROBARA_WORKFLOW'],
  ['ciRunId', 'PROBARA_CI_RUN_ID'],
  ['ciRunAttempt', 'PROBARA_CI_RUN_ATTEMPT'],
  ['ciJob', 'PROBARA_CI_JOB'],
  ['ciJobUrl', 'PROBARA_CI_JOB_URL'],
  ['shard', 'PROBARA_SHARD'],
  ['machine', 'PROBARA_MACHINE'],
  ['buildUrl', 'PROBARA_BUILD_URL'],
];
const NUMBERS: ReadonlySet<string> = new Set(['pullRequestNumber', 'ciRunAttempt']);

/**
 * Detects the CI job from `env`. An unknown provider that sets `CI` (or `CONTINUOUS_INTEGRATION`)
 * is `other`; without one, `ci` is `false`. The `PROBARA_*` variables override each field, and
 * `PROBARA_CI` says whether this is a CI. Values are returned as found: pass them through
 * `sanitizeRunSource` before sending them.
 */
export function detectCiContext(
  env: Env = process.env,
  readFile: ReadTextFile = (path) => readFileSync(path, 'utf8'),
): CiContext {
  const read = envReader(env);
  const base = detectCiSource(env);
  const details = base.provider === undefined ? undefined : DETAILS[base.provider];
  const other =
    details === undefined ? OTHER_PROVIDERS.find((candidate) => candidate.detect(read)) : undefined;
  const generic = [read('CI'), read('CONTINUOUS_INTEGRATION')].some(
    (value) => value !== undefined && !FALSE.test(value),
  );
  const { buildName, ...found }: Detected & { buildName?: string | undefined } = other?.read(
    read,
  ) ?? {
    branch: base.branch,
    commit: base.commit,
    buildUrl: base.buildUrl,
    buildName: base.buildName,
  };
  const added = details?.read(read, base, readFile) ?? {};
  const provider = details?.provider ?? other?.provider ?? (generic ? 'other' : undefined);
  const values: Record<string, unknown> = {
    ...found,
    provider,
    machine: machineOf(MACHINES[provider ?? '']?.(read)),
  };
  for (const [field, value] of Object.entries(added))
    if (value !== undefined) values[field] = value;
  // Buildkite names the commit HEAD until its checkout resolves it: git knows it.
  if (values.commit === 'HEAD') values.commit = undefined;

  for (const [field, variable] of OVERRIDES) {
    const text = read(variable);
    if (text !== undefined) values[field] = NUMBERS.has(field) ? Number(text) : text;
  }
  const forced = read('PROBARA_CI');
  const ci =
    forced !== undefined && (TRUE.test(forced) || FALSE.test(forced))
      ? TRUE.test(forced)
      : values.provider !== undefined;
  const source = Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as CiSource;
  return {
    source: { ...source, ci },
    ...(buildName === undefined ? {} : { buildName }),
  };
}
