/**
 * The source of a Probara Snap build: the commit, the branches and the pull request it is of. Each
 * one is the option that was set, else its variable, else what the CI says, else what git says.
 */
import { envReader, type Env, type ReadTextFile } from './ci.js';
import { runGit, type GitRunner } from './git.js';
import type { Logger } from './logger.js';
import { isFullCommit } from './snap-contract.js';
import {
  detectSnapCiSource,
  DEPLOYMENT_EVENTS,
  FOREIGN_COMMIT_EVENTS,
  type SnapCiInfo,
  type SnapCommitDetails,
} from './snap-ci.js';
import { resolvePullRequestSetting } from './snap-settings.js';

/** What names the source of a Snap build, over the variables and what the CI says. */
export interface SnapSourceOptions {
  /** `PROBARA_COMMIT`: the commit the screenshots are of, a full SHA. */
  commit?: string | undefined;
  /** `PROBARA_BRANCH`: the branch the screenshots are of. */
  branch?: string | undefined;
  /**
   * `PROBARA_SNAP_BASE_BRANCH`: the branch the build is compared with. Defaults to the one the pull
   * request targets, else to the default branch of the repository.
   */
  baseBranch?: string | undefined;
  /** `PROBARA_SNAP_PULL_REQUEST`: the number of the pull or merge request, or `false` for none. */
  pullRequest?: number | false | undefined;
}

/** Options of {@link resolveSnapSource}. */
export interface ResolveSnapSourceOptions extends SnapSourceOptions {
  /** The environment `PROBARA_*` and CI variables are read from. Defaults to `process.env`. */
  env?: Env | undefined;
  /** The git checkout. Defaults to the current directory. */
  cwd?: string | undefined;
  /**
   * Asks the GitHub API, with `GITHUB_TOKEN` when the job has it, for the open pull request of a
   * commit GitHub Actions names none for (a push, a deployment). Defaults to `false`: no request is sent.
   */
  findPullRequest?: boolean | undefined;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch | undefined;
  /** Reads the event payload of GitHub Actions. Defaults to the file system. */
  readFile?: ReadTextFile | undefined;
  /** Defaults to {@link runGit}. */
  gitRunner?: GitRunner | undefined;
  /** Where the reason a pull request was not found goes, at the debug level. */
  logger?: Logger | undefined;
}

/** What {@link resolveSnapSource} found. A field nothing names is missing. */
export interface SnapSource {
  /** Lowercase, as found: only an upload requires a full SHA. */
  commit?: string;
  /** The merge of `commit` and its base branch the CI ran the tests on, when it is another commit. */
  builtCommit?: string;
  /** The title and the author of `commit`, where the CI says them. */
  commitDetails?: SnapCommitDetails;
  branch?: string;
  /** The branch that was set, else the one the pull request targets. */
  baseBranch?: string;
  /** The default branch of the repository, where the CI says it. */
  defaultBranch?: string;
  pullRequestNumber?: number;
  /** GitHub found the pull request by its commit, and it is of a fork. */
  isOfFork?: true;
  /** The merge of the base branch and `commit` the CI built, when it built one. */
  testMerge?: string;
  /** Such as `github-actions`. */
  ciProvider?: string;
  /** The run of the CI, which its attempts share. */
  ciRunId?: string;
  /** The attempt of the run, on GitHub Actions. */
  ciRunAttempt?: number;
  /** The pull requests of a merge queue run, as far as the CI names them. */
  mergeQueuePullRequests?: number[];
  /** The repository, `owner/name`, where GitHub Actions or the origin of the checkout names it. */
  repository?: string;
  /** The values that cannot be used, each named. */
  problems: string[];
}

/** Read here, so that what the CI itself says stays known beside them. */
const OVERRIDES: readonly string[] = [
  'PROBARA_COMMIT',
  'PROBARA_BRANCH',
  'PROBARA_SNAP_BASE_BRANCH',
  'PROBARA_SNAP_PULL_REQUEST',
];
const GITHUB_TIMEOUT_MS = 10_000;
const LOOKUP_EVENTS: readonly string[] = [
  'push',
  'workflow_run',
  'check_run',
  ...DEPLOYMENT_EVENTS,
  'repository_dispatch',
];

/** The merge commit the CI built, when `commit` is the head it merged. */
function builtCommitOf(ci: SnapCiInfo, commit: string | undefined, env: Env): string | undefined {
  const built = ci.commit?.toLowerCase();
  const foreign =
    ci.provider === 'github-actions' &&
    FOREIGN_COMMIT_EVENTS.includes(envReader(env)('GITHUB_EVENT_NAME') ?? '');
  return built !== undefined &&
    isFullCommit(built) &&
    !foreign &&
    commit !== undefined &&
    built !== commit &&
    commit === ci.headCommit?.toLowerCase()
    ? built
    : undefined;
}

function commitDetailsOf(
  ci: SnapCiInfo,
  commit: string | undefined,
): SnapCommitDetails | undefined {
  if (ci.commitDetails === undefined || ci.commitDetails.commit !== commit) return undefined;
  const { title, authorName } = ci.commitDetails;
  return { title, authorName };
}

/** `owner/name` of a remote URL, without its host and credentials. */
function repositoryOf(url: string | undefined): string | undefined {
  return /[:/]([^:/\s]+\/[^:/\s]+?)(?:\.git)?\/?$/.exec(url ?? '')?.[1];
}

function gitReader(git: GitRunner, cwd: string) {
  return async (...args: string[]): Promise<string | undefined> => {
    try {
      const output = (await git(args, cwd)).trim();
      return output === '' ? undefined : output;
    } catch {
      return undefined;
    }
  };
}

interface OpenPullRequest {
  number: number;
  baseBranch?: string | undefined;
  /** Its own branch, after its owner (`octocat:main`) when it is of a fork. */
  branch?: string | undefined;
  isOfFork: boolean;
}

/** The open pull request whose head is `commit`, as the GitHub API lists those of the branch, else of the commit. */
async function openPullRequestOf(
  {
    repository,
    commit,
    branch,
  }: { repository: string; commit: string; branch: string | undefined },
  token: string,
  api: string,
  fetchImpl: typeof fetch,
): Promise<OpenPullRequest | undefined> {
  const [owner = ''] = repository.split('/');
  const path =
    branch === undefined
      ? `commits/${commit}/pulls?per_page=30`
      : `pulls?${new URLSearchParams({
          state: 'open',
          head: branch.includes(':') ? branch : `${owner}:${branch}`,
          per_page: '30',
        }).toString()}`;
  const response = await fetchImpl(`${api}/repos/${repository}/${path}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const pulls = (await response.json()) as {
    number: number;
    state?: string;
    head?: {
      sha?: string;
      ref?: string;
      repo?: { full_name?: string; owner?: { login?: string } } | null;
    };
    base?: { ref?: string };
  }[];
  const pull = pulls.find(
    ({ state, head }) => state !== 'closed' && head?.sha?.toLowerCase() === commit.toLowerCase(),
  );
  if (pull === undefined) return undefined;
  const { ref, repo } = pull.head ?? {};
  const fork = repo?.full_name !== undefined && repo.full_name !== repository;
  return {
    number: pull.number,
    baseBranch: pull.base?.ref,
    branch: fork && ref !== undefined ? `${repo.owner?.login ?? ''}:${ref}` : ref,
    isOfFork: fork,
  };
}

/**
 * The pull request of a GitHub Actions run whose event names none. None on the default branch: its
 * builds are references, even while a pull request merges it into another branch.
 */
async function findPullRequest(
  ci: SnapCiInfo,
  source: { commit: string | undefined; branch: string | undefined },
  options: ResolveSnapSourceOptions,
  env: Env,
): Promise<OpenPullRequest | undefined> {
  const read = envReader(env);
  const token = read('GITHUB_TOKEN');
  const { repository, defaultBranch } = ci;
  const { commit } = source;
  const event = read('GITHUB_EVENT_NAME') ?? '';
  const isDeployment = DEPLOYMENT_EVENTS.includes(event);
  const branch = isDeployment ? undefined : source.branch;
  if (
    options.findPullRequest !== true ||
    ci.provider !== 'github-actions' ||
    !LOOKUP_EVENTS.includes(event) ||
    token === undefined ||
    repository === undefined ||
    commit === undefined ||
    defaultBranch === undefined ||
    branch === defaultBranch ||
    (branch === undefined && !isDeployment && event !== 'repository_dispatch')
  ) {
    return undefined;
  }
  try {
    return await openPullRequestOf(
      { repository, commit, branch },
      token,
      read('GITHUB_API_URL') ?? 'https://api.github.com',
      options.fetch ?? fetch,
    );
  } catch (error) {
    const reason = error instanceof Error ? error.name : 'unknown error';
    options.logger?.debug(`GitHub named no pull request of the commit (${reason})`);
    return undefined;
  }
}

/**
 * Resolves the source of a Snap build: every option wins over its variable, which wins over what
 * the CI says (see {@link detectSnapCiSource}); git gives the commit and the branch of the checkout
 * without a CI, or where one names neither, and the branch only of the commit that is checked out. On GitHub Actions a missing commit stays missing: the
 * event builds another commit than the one checked out. Never rejects.
 */
export async function resolveSnapSource(
  options: ResolveSnapSourceOptions = {},
): Promise<SnapSource> {
  const env = options.env ?? process.env;
  const read = envReader(env);
  const text = (option: string | undefined, name: string) => {
    const given = option?.trim() ?? '';
    return given === '' ? read(name) : given;
  };
  const overrides = Object.fromEntries(OVERRIDES.map((name) => [name, undefined]));
  const ci = detectSnapCiSource({ ...env, ...overrides }, options.readFile);
  const git = gitReader(options.gitRunner ?? runGit, options.cwd ?? process.cwd());

  const chosenCommit = text(options.commit, 'PROBARA_COMMIT');
  let commit = chosenCommit ?? ci.headCommit;
  if (chosenCommit === undefined && !isFullCommit(commit)) {
    if (commit !== undefined || ci.provider !== 'github-actions') {
      const args = ['rev-parse', '--verify', '--quiet', '--end-of-options'];
      commit = (await git(...args, `${commit ?? 'HEAD'}^{commit}`)) ?? commit;
    }
  }
  const isCheckedOut =
    commit === undefined || (await git('rev-parse', 'HEAD')) === commit.toLowerCase();
  const event = ci.provider === 'github-actions' ? (read('GITHUB_EVENT_NAME') ?? '') : '';
  const checkedOut = async () => {
    if (!isCheckedOut || DEPLOYMENT_EVENTS.includes(event)) return undefined;
    const branch = await git('rev-parse', '--abbrev-ref', 'HEAD');
    return branch === 'HEAD' ? undefined : branch;
  };
  /** The default branch, when the history of the checkout says that it holds the commit. */
  const heldByDefault = async () => {
    if (ci.defaultBranch === undefined || commit === undefined) return undefined;
    const base = await git('merge-base', commit, `refs/remotes/origin/${ci.defaultBranch}`);
    return base === commit.toLowerCase() ? ci.defaultBranch : undefined;
  };
  const named =
    text(options.branch, 'PROBARA_BRANCH') ??
    ci.branch ??
    (event === 'repository_dispatch' ? await heldByDefault() : undefined);
  const repository =
    ci.repository ??
    (ci.provider === undefined
      ? repositoryOf(await git('config', '--get', 'remote.origin.url'))
      : undefined);

  const pullRequest = resolvePullRequestSetting(options.pullRequest, 'pullRequest', env);
  const found =
    pullRequest.value === undefined && ci.pullRequestNumber === undefined
      ? await findPullRequest(ci, { commit, branch: named ?? (await checkedOut()) }, options, env)
      : undefined;
  const branch = named ?? found?.branch ?? (await checkedOut());
  const number =
    pullRequest.value === false
      ? undefined
      : (pullRequest.value ?? ci.pullRequestNumber ?? found?.number);
  const targeted = ci.baseBranch ?? found?.baseBranch;
  const baseBranch = text(options.baseBranch, 'PROBARA_SNAP_BASE_BRANCH') ?? targeted;
  const mergesBase = targeted !== undefined && baseBranch === targeted && ci.commit !== commit;

  const values = {
    commit: commit?.toLowerCase(),
    builtCommit: builtCommitOf(ci, commit?.toLowerCase(), env),
    commitDetails: commitDetailsOf(ci, commit?.toLowerCase()),
    ciRunId: ci.runId,
    ciRunAttempt: ci.runAttempt,
    mergeQueuePullRequests: ci.mergeQueuePullRequests,
    branch,
    baseBranch,
    defaultBranch: ci.defaultBranch,
    pullRequestNumber: number,
    isOfFork: found?.isOfFork === true && number === found.number ? true : undefined,
    testMerge: mergesBase ? ci.commit?.toLowerCase() : undefined,
    ciProvider: ci.provider,
    repository,
  };
  return {
    ...Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)),
    problems: pullRequest.problem === undefined ? [] : [pullRequest.problem],
  };
}
