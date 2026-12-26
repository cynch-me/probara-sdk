/**
 * Detection of what a Probara Snap build needs from the CI, on top of what a run source holds: the
 * head commit, branch and number of a pull request, the branches of the baseline and the nonce. The
 * source of a run (`detectCiSource`) reads none of it.
 */
import { readFileSync } from 'node:fs';
import {
  CI_PROVIDERS,
  ciSourceOf,
  compose,
  envReader,
  positiveInteger,
  stripPrefix,
  unlessTag,
  type CiInfo,
  type CiProvider,
  type Env,
  type Read,
} from './ci.js';
import { isFullCommit } from './snap-contract.js';

/**
 * What a Probara Snap build needs from the CI on top of {@link CiInfo}: the commit and the base
 * branch screenshots are compared for, and what makes the jobs of one CI run join one build.
 * `pullRequestNumber` is the pull or merge request of every provider that gives one.
 */
export interface SnapCiInfo extends CiInfo {
  /**
   * The commit the screenshots are of, and the one that gets the status of the build: the head of
   * the pull or merge request where `commit` is a merge commit the CI made or a commit of the
   * default branch, otherwise `commit`. Missing on a `pull_request_target`, `workflow_run` or
   * `check_run` event of GitHub Actions whose payload (`GITHUB_EVENT_PATH`) cannot be read.
   */
  headCommit?: string;
  /** The branch a pull or merge request targets, where the provider says. */
  baseBranch?: string;
  /** The default branch of the repository, where the provider says. */
  defaultBranch?: string;
  /** What stands for the branch of a deployment of a commit when nothing names one: `deployment/<environment>`, never the name of a branch. */
  fallbackBranch?: string;
  /** The deployment is of the production environment, so its commit may be one of the default branch. */
  deploysDefault?: true;
  /**
   * What the jobs of one CI run share: the run id and attempt on GitHub Actions (`9876-2`), else
   * the provider's pipeline id.
   */
  snapNonce?: string;
  /** What the provider says of a commit, to show with the build of that commit. */
  commitDetails?: SnapCommitDetails & { commit: string };
  /** The run of the provider: the run id of GitHub Actions, else its pipeline id. */
  runId?: string;
  /** The attempt of the run, on GitHub Actions: `1`, then one more for each re-run. */
  runAttempt?: number;
  /** The pull requests a merge queue run tests: the one the queue branch of GitHub names. */
  mergeQueuePullRequests?: number[];
}

/** The first line of a commit message and the name of its author. */
export interface SnapCommitDetails {
  title: string;
  authorName: string;
}

/** Reads a file as UTF-8 text; throws when it cannot. */
export type ReadTextFile = (path: string) => string;

type Field = (read: Read) => string | undefined;

/** Where one provider says what Snap reads and a run source does not. */
interface SnapRules {
  /** The head commit, when the commit of the provider is a test merge. */
  headCommit?: Field;
  /** The branch, when it differs from the one of the run source. */
  branch?: Field;
  baseBranch?: Field;
  defaultBranch?: Field;
  pullRequest?: Field;
  /** What the jobs of one pipeline share, apart from re-runs where the provider tells them apart. */
  nonce: Field;
  /** The run, when the nonce is not only that. */
  runId?: Field;
  commitTitle?: Field;
  /** `Name <email>`: only the name is kept. */
  commitAuthor?: Field;
}

const variable =
  (name: string): Field =>
  (read) =>
    read(name);

/** The merge request of a branch pipeline: the first open one of a branch that is not the default. */
function openMergeRequestOf(read: Read): string | undefined {
  if (read('CI_COMMIT_REF_NAME') === read('CI_DEFAULT_BRANCH')) return undefined;
  return /!(\d+)/.exec(read('CI_OPEN_MERGE_REQUESTS') ?? '')?.[1];
}

const RULES: Readonly<Record<string, SnapRules>> = {
  'github-actions': {
    baseBranch: variable('GITHUB_BASE_REF'),
    nonce: (read) =>
      compose([read('GITHUB_RUN_ID')], (runId) => `${runId}-${read('GITHUB_RUN_ATTEMPT') ?? '1'}`),
    runId: variable('GITHUB_RUN_ID'),
  },
  gitlab: {
    headCommit: variable('CI_MERGE_REQUEST_SOURCE_BRANCH_SHA'),
    baseBranch: variable('CI_MERGE_REQUEST_TARGET_BRANCH_NAME'),
    defaultBranch: variable('CI_DEFAULT_BRANCH'),
    pullRequest: (read) => read('CI_MERGE_REQUEST_IID') ?? openMergeRequestOf(read),
    nonce: variable('CI_PIPELINE_ID'),
    commitTitle: variable('CI_COMMIT_TITLE'),
    commitAuthor: variable('CI_COMMIT_AUTHOR'),
  },
  circleci: {
    pullRequest: (read) =>
      /\/pull\/(\d+)/.exec(read('CIRCLE_PULL_REQUEST') ?? '')?.[1] ?? read('CIRCLE_PR_NUMBER'),
    nonce: variable('CIRCLE_WORKFLOW_ID'),
  },
  'azure-pipelines': {
    headCommit: variable('SYSTEM_PULLREQUEST_SOURCECOMMITID'),
    baseBranch: variable('SYSTEM_PULLREQUEST_TARGETBRANCH'),
    // external: the id is the number in Azure Repos alone; for GitHub it is GitHub's internal id.
    pullRequest: (read) =>
      read('BUILD_REPOSITORY_PROVIDER') === 'TfsGit'
        ? read('SYSTEM_PULLREQUEST_PULLREQUESTID')
        : read('SYSTEM_PULLREQUEST_PULLREQUESTNUMBER'),
    nonce: variable('BUILD_BUILDID'),
  },
  jenkins: {
    branch: variable('CHANGE_BRANCH'),
    baseBranch: variable('CHANGE_TARGET'),
    pullRequest: variable('CHANGE_ID'),
    nonce: variable('BUILD_TAG'),
  },
  bitbucket: {
    baseBranch: variable('BITBUCKET_PR_DESTINATION_BRANCH'),
    pullRequest: variable('BITBUCKET_PR_ID'),
    nonce: variable('BITBUCKET_PIPELINE_UUID'),
  },
  buildkite: {
    baseBranch: variable('BUILDKITE_PULL_REQUEST_BASE_BRANCH'),
    defaultBranch: variable('BUILDKITE_PIPELINE_DEFAULT_BRANCH'),
    pullRequest: variable('BUILDKITE_PULL_REQUEST'),
    nonce: variable('BUILDKITE_BUILD_ID'),
  },
  travis: {
    headCommit: variable('TRAVIS_PULL_REQUEST_SHA'),
    baseBranch: (read) =>
      positiveInteger(read('TRAVIS_PULL_REQUEST')) === undefined
        ? undefined
        : read('TRAVIS_BRANCH'),
    pullRequest: variable('TRAVIS_PULL_REQUEST'),
    nonce: variable('TRAVIS_BUILD_ID'),
  },
  bitrise: {
    baseBranch: variable('BITRISEIO_GIT_BRANCH_DEST'),
    pullRequest: variable('BITRISE_PULL_REQUEST'),
    nonce: variable('BITRISEIO_PIPELINE_ID'),
  },
  heroku: { nonce: variable('HEROKU_TEST_RUN_ID') },
};

/** The providers of a run source, then the ones only Snap knows. */
const SNAP_PROVIDERS: readonly CiProvider[] = [
  ...CI_PROVIDERS,
  {
    name: 'travis',
    detect: (read) => read('TRAVIS') === 'true',
    info: (read) => ({
      // external: on a pull request build TRAVIS_BRANCH is the branch it targets.
      branch:
        read('TRAVIS_PULL_REQUEST_BRANCH') ?? unlessTag(read('TRAVIS_BRANCH'), read('TRAVIS_TAG')),
      commit: read('TRAVIS_COMMIT'),
      buildUrl: read('TRAVIS_BUILD_WEB_URL'),
    }),
  },
  {
    name: 'bitrise',
    detect: (read) => read('BITRISE_IO') === 'true',
    info: (read) => ({
      branch: unlessTag(read('BITRISE_GIT_BRANCH'), read('BITRISE_GIT_TAG')),
      commit: read('BITRISE_GIT_COMMIT'),
      buildUrl: read('BITRISE_BUILD_URL'),
    }),
  },
  {
    name: 'heroku',
    detect: (read) => read('HEROKU_TEST_RUN_ID') !== undefined,
    info: (read) => ({
      branch: read('HEROKU_TEST_RUN_BRANCH'),
      commit: read('HEROKU_TEST_RUN_COMMIT_VERSION'),
    }),
  },
];

/** The events of GitHub Actions whose `GITHUB_SHA` may be a commit of the default branch instead of the one built. */
export const FOREIGN_COMMIT_EVENTS: readonly string[] = [
  'pull_request_target',
  'workflow_run',
  'check_run',
  'repository_dispatch',
];

/** The events of a deployment: GitHub names its commit and environment, not always its branch. */
export const DEPLOYMENT_EVENTS: readonly string[] = ['deployment', 'deployment_status'];

/** A JSON value read by path, each step `undefined` when it is missing. */
function valueAt(value: unknown, ...path: readonly (string | number)[]): unknown {
  let found = value;
  for (const key of path) {
    if (typeof found !== 'object' || found === null) return undefined;
    found = (found as Record<string | number, unknown>)[key];
  }
  return found;
}

function textAt(value: unknown, ...path: readonly (string | number)[]): string | undefined {
  const found = valueAt(value, ...path);
  return typeof found === 'string' && found.trim() !== '' ? found.trim() : undefined;
}

interface GitHubEvent {
  headCommit?: string | undefined;
  branch?: string | undefined;
  baseBranch?: string | undefined;
  defaultBranch?: string | undefined;
  fallbackBranch?: string | undefined;
  deploysDefault?: true | undefined;
  /** The commit is another one than the one of `GITHUB_REF_NAME`, whose branch is then not its own. */
  foreignCommit?: true | undefined;
  pullRequest?: string | undefined;
  commitDetails?: SnapCiInfo['commitDetails'];
}

/** Without both, or without its SHA, a commit has no details. */
function detailsOf(
  commit: string | undefined,
  message: string | undefined,
  author: string | undefined,
): SnapCiInfo['commitDetails'] {
  const title = message?.split('\n', 1)[0]?.trim() ?? '';
  const authorName = author?.replace(/<[^>]*>\s*$/, '').trim() ?? '';
  return commit === undefined || title === '' || authorName === ''
    ? undefined
    : { commit: commit.toLowerCase(), title, authorName };
}

function commitDetailsAt(payload: unknown, ...path: string[]): SnapCiInfo['commitDetails'] {
  return detailsOf(
    textAt(payload, ...path, 'id'),
    textAt(payload, ...path, 'message'),
    textAt(payload, ...path, 'author', 'name'),
  );
}

/** The base branch and the pull request of a GitHub merge queue branch. */
function mergeQueueOf(branch: string | undefined): GitHubEvent {
  const match = /^gh-readonly-queue\/(.+)\/pr-(\d+)-[0-9a-f]+$/.exec(branch ?? '');
  return { baseBranch: match?.[1], pullRequest: match?.[2] };
}

function pullRequestAt(payload: unknown, ...path: readonly (string | number)[]): GitHubEvent {
  const number = valueAt(payload, ...path, 'number');
  return {
    headCommit: textAt(payload, ...path, 'head', 'sha'),
    baseBranch: textAt(payload, ...path, 'base', 'ref'),
    pullRequest: typeof number === 'number' ? String(number) : undefined,
  };
}

/** The head branch of a workflow run, after its owner (`octocat:main`) when it is of a fork. */
function workflowRunBranch(payload: unknown, repository: string | undefined): string | undefined {
  const branch = textAt(payload, 'workflow_run', 'head_branch');
  const source = textAt(payload, 'workflow_run', 'head_repository', 'full_name');
  const owner = textAt(payload, 'workflow_run', 'head_repository', 'owner', 'login');
  return branch === undefined ||
    owner === undefined ||
    source === undefined ||
    source === repository
    ? branch
    : `${owner}:${branch}`;
}

function payloadOf(path: string | undefined, readFile: ReadTextFile): unknown {
  try {
    return path === undefined ? undefined : (JSON.parse(readFile(path)) as unknown);
  } catch {
    return undefined;
  }
}

/** Whether GitHub Actions runs the `pull_request` event of a fork, which gets no secret. */
export function isForkPullRequest(
  env: Env = process.env,
  readFile: ReadTextFile = (path) => readFileSync(path, 'utf8'),
): boolean {
  const read = envReader(env);
  if (read('GITHUB_EVENT_NAME') !== 'pull_request') return false;
  const payload = payloadOf(read('GITHUB_EVENT_PATH'), readFile);
  // external: GitHub gives a null head repository once the fork was deleted.
  if (valueAt(payload, 'pull_request', 'head', 'repo') === null) return true;
  const head = textAt(payload, 'pull_request', 'head', 'repo', 'full_name');
  return head !== undefined && head.toLowerCase() !== read('GITHUB_REPOSITORY')?.toLowerCase();
}

/** The branch a ref names, in full or alone: none for a tag, another ref or a commit. */
function branchOfRef(ref: string | undefined): string | undefined {
  const branch = stripPrefix(ref, 'refs/heads/');
  return branch === undefined || branch.startsWith('refs/') || isFullCommit(branch)
    ? undefined
    : branch;
}

/** What the event of a GitHub Actions run and its payload say. */
function gitHubEventOf(
  read: Read,
  branch: string | undefined,
  readFile: ReadTextFile,
): GitHubEvent {
  const name = read('GITHUB_EVENT_NAME') ?? '';
  const path = read('GITHUB_EVENT_PATH');
  const payload = payloadOf(path, readFile);
  const defaultBranch = textAt(payload, 'repository', 'default_branch');
  if (name === 'merge_group') {
    const commitDetails = commitDetailsAt(payload, 'merge_group', 'head_commit');
    return { defaultBranch, commitDetails, ...mergeQueueOf(branch) };
  }
  if (name.startsWith('pull_request')) {
    return { defaultBranch, ...pullRequestAt(payload, 'pull_request') };
  }
  if (name === 'workflow_run') {
    return {
      defaultBranch,
      ...pullRequestAt(payload, 'workflow_run', 'pull_requests', 0),
      headCommit: textAt(payload, 'workflow_run', 'head_sha'),
      branch: workflowRunBranch(payload, read('GITHUB_REPOSITORY')),
      commitDetails: commitDetailsAt(payload, 'workflow_run', 'head_commit'),
    };
  }
  if (name === 'check_run') {
    return {
      defaultBranch,
      ...pullRequestAt(payload, 'check_run', 'pull_requests', 0),
      headCommit: textAt(payload, 'check_run', 'head_sha'),
      branch: textAt(payload, 'check_run', 'check_suite', 'head_branch'),
    };
  }
  if (DEPLOYMENT_EVENTS.includes(name)) {
    const production = valueAt(payload, 'deployment', 'production_environment') === true;
    const environment = textAt(payload, 'deployment', 'environment');
    return {
      defaultBranch,
      fallbackBranch: environment === undefined ? undefined : `deployment/${environment}`,
      deploysDefault: production ? true : undefined,
    };
  }
  if (name === 'repository_dispatch') {
    // external: the client_payload Vercel sends, which GitHub leaves to the sender.
    const sha = textAt(payload, 'client_payload', 'git', 'sha');
    if (sha === undefined || !isFullCommit(sha)) {
      return { defaultBranch, headCommit: read('GITHUB_SHA') };
    }
    return {
      defaultBranch,
      headCommit: sha,
      branch: branchOfRef(textAt(payload, 'client_payload', 'git', 'ref')),
      foreignCommit: sha.toLowerCase() === read('GITHUB_SHA')?.toLowerCase() ? undefined : true,
    };
  }
  return { defaultBranch, commitDetails: commitDetailsAt(payload, 'head_commit') };
}

/**
 * {@link detectCiSource}, plus what a Probara Snap build is created from: the head commit, the base
 * and the default branch, the pull or merge request and the nonce the jobs of one CI run share (see
 * {@link SnapCiInfo}). It also knows Travis CI, Bitrise and Heroku CI. `PROBARA_COMMIT`,
 * `PROBARA_BRANCH`, `PROBARA_SNAP_BASE_BRANCH` and `PROBARA_SNAP_PULL_REQUEST` (a number, or
 * `false` for none) win over what the CI says.
 *
 * On GitHub Actions the event payload names the pull request of `pull_request`,
 * `pull_request_target`, `workflow_run` and `check_run`, whose commit is its head. A `merge_group`
 * run keeps its commit and its queue branch (`gh-readonly-queue/<base>/pr-<n>-<sha>`), and reports
 * `<base>` as the base branch and `<n>` as the pull request. A `repository_dispatch` run is of the
 * commit and branch its `client_payload.git` names (`sha`, `ref`), as Vercel sends them; without a `ref`,
 * its branch is not known.
 */
export function detectSnapCiSource(
  env: Env = process.env,
  readFile: ReadTextFile = (path) => readFileSync(path, 'utf8'),
): SnapCiInfo {
  const read = envReader(env);
  const provider = SNAP_PROVIDERS.find((candidate) => candidate.detect(read));
  const { pullRequestNumber, branch, ...source } = ciSourceOf(provider, read);
  const rules = provider === undefined ? undefined : RULES[provider.name];
  const onGitHub = provider?.name === 'github-actions';
  const event = onGitHub ? gitHubEventOf(read, branch, readFile) : {};
  const builtCommit =
    onGitHub && FOREIGN_COMMIT_EVENTS.includes(read('GITHUB_EVENT_NAME') ?? '')
      ? undefined
      : source.commit;
  const queued =
    onGitHub && read('GITHUB_EVENT_NAME') === 'merge_group'
      ? positiveInteger(event.pullRequest)
      : undefined;
  const pullRequest = read('PROBARA_SNAP_PULL_REQUEST');
  const values = {
    ...source,
    branch:
      read('PROBARA_BRANCH') ??
      event.branch ??
      (event.foreignCommit === true ? undefined : (rules?.branch?.(read) ?? branch)),
    pullRequestNumber:
      pullRequest === 'false'
        ? undefined
        : (positiveInteger(pullRequest) ??
          positiveInteger(event.pullRequest ?? rules?.pullRequest?.(read)) ??
          pullRequestNumber),
    headCommit:
      read('PROBARA_COMMIT') ?? event.headCommit ?? rules?.headCommit?.(read) ?? builtCommit,
    baseBranch:
      read('PROBARA_SNAP_BASE_BRANCH') ??
      event.baseBranch ??
      stripPrefix(rules?.baseBranch?.(read), 'refs/heads/'),
    defaultBranch: event.defaultBranch ?? rules?.defaultBranch?.(read),
    fallbackBranch: event.fallbackBranch,
    deploysDefault: event.deploysDefault,
    snapNonce: rules?.nonce(read),
    commitDetails:
      event.commitDetails ??
      detailsOf(source.commit, rules?.commitTitle?.(read), rules?.commitAuthor?.(read)),
    runId: (rules?.runId ?? rules?.nonce)?.(read),
    runAttempt: onGitHub ? positiveInteger(read('GITHUB_RUN_ATTEMPT')) : undefined,
    mergeQueuePullRequests: queued === undefined ? undefined : [queued],
  };
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}
