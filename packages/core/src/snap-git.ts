/**
 * The commits Probara Snap picks the baseline build among: the merge base of the head commit and
 * its base branch (else the default branch of the repository), then its ancestors, closest first.
 * Read from the local git history, deepened
 * from origin when the checkout is shallow, so Snap needs no link to the git provider. Node only.
 *
 * The branches come from the CI, where whoever opens a pull request names them. git is therefore
 * spawned without a shell, and every branch and commit is passed after `--end-of-options`, so a
 * branch named `--upload-pack=<command>` stays a ref and never becomes an option.
 */
import { execFile } from 'node:child_process';
import { SNAP_PARENT_COMMITS_MAX } from './generated/limits.js';
import type { Logger } from './logger.js';
import { messageOf } from './runtime.js';
import type { SnapCommitDetails } from './snap-ci.js';
import { isFullCommit } from './snap-contract.js';

/**
 * Runs git with `args` in `cwd` and resolves its stdout; rejects when git fails, is missing or takes longer than
 * `timeoutMs`, which a request to the remote gives.
 */
export type GitRunner = (
  args: readonly string[],
  cwd: string,
  timeoutMs?: number,
) => Promise<string>;

export interface SnapParentCommitsInput {
  /** The git checkout. */
  cwd: string;
  /** The head commit of the build, a full SHA. */
  commit: string;
  /** The branch of the build. */
  branch: string;
  /** The branch the build is compared with. Without it, the default branch of the repository. */
  baseBranch?: string | undefined;
  /** The default branch, when the CI says it. Otherwise the remote says it (`origin/HEAD`). */
  defaultBranch?: string | undefined;
  /** The default branch when neither the CI, the remote nor the repository names one. */
  fallbackBranch?: string | undefined;
  /** The full SHA the list starts at, when the build is compared with one commit. */
  from?: string | undefined;
  /** The build is of a pull request: its branch is never the base, not even one of the same name. */
  pullRequest?: boolean | undefined;
  /**
   * The merge commit of the base branch and `commit` the CI may have checked out. When it did, the
   * list starts at its first parent: the screenshots hold everything the base branch had then.
   */
  testMerge?: string | undefined;
  logger: Logger;
  /** At most this many commits. Defaults to what the API accepts. */
  max?: number | undefined;
  /** Defaults to {@link runGit}. */
  git?: GitRunner | undefined;
  /** Waits before a fetch is retried. Defaults to `setTimeout`. */
  sleep?: ((ms: number) => Promise<void>) | undefined;
  /** The clock the fetches are bounded by. Defaults to `Date.now`. */
  now?: (() => number) | undefined;
}

/** How many commits a shallow clone is deepened to, one fetch after the other. */
const DEPTHS = [200, 500, 1000, 2000, 3500, 5000];
/** The first of them for the ancestors of the commit the list starts at. */
const HISTORY_DEPTH = 1000;
/** All the requests to the remote take this long at most: the build goes with what they gave. */
const DEEPENING_MS = 60_000;
const HEAD_REF = 'refs/probara/snap/head';
const BASE_REF = 'refs/probara/snap/base';
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD';
const UNSAFE_BRANCH = /[\s:^~?*[\\]|\.\.|^[-+]/;
const LOCK_RETRIES = 3;
const LOCK_DELAY_MS = 500;
const GIT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * git from the PATH, without a shell, never prompting for credentials. Only a fetch reaches the
 * remote: a read of a partial clone does not download the objects it lacks.
 */
export const runGit: GitRunner = (args, cwd, timeoutMs = GIT_TIMEOUT_MS) =>
  new Promise((resolve, reject) => {
    execFile(
      'git',
      [...args],
      {
        cwd,
        timeout: Math.min(timeoutMs, GIT_TIMEOUT_MS),
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          ...(args[0] === 'fetch' ? {} : { GIT_NO_LAZY_FETCH: '1' }),
        },
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        const failure: Error = Object.assign(error, { stderr });
        reject(failure);
      },
    );
  });

/** Why the history cannot be read, in the words of the warning. */
class HistoryProblem extends Error {}

interface Context {
  cwd: string;
  git: GitRunner;
  logger: Logger;
  sleep: (ms: number) => Promise<void>;
  /** How long the requests to the remote may still take, in milliseconds. */
  timeLeft: () => number;
  max: number;
}

function outputOf(error: unknown): string {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  return `${messageOf(error)}\n${typeof stderr === 'string' ? stderr : ''}`.trim();
}

const LOCK_CONTENTION =
  /\.lock': File exists|Another git process seems to be running|shallow file has changed|cannot lock ref/;

function isLockContention(error: unknown): boolean {
  return LOCK_CONTENTION.test(outputOf(error));
}

/** Runs a git that talks to origin, for the time that is left. */
async function askOrigin(context: Context, args: readonly string[]): Promise<string> {
  const left = context.timeLeft();
  if (left <= 0) throw new Error('no time is left to ask origin');
  return context.git(args, context.cwd, left);
}

/** Fetches `refs` from origin; retries while another git process holds a `.git/*.lock`. */
async function fetchFromOrigin(
  context: Context,
  options: readonly string[],
  refs: readonly string[],
): Promise<boolean> {
  const args = ['fetch', '--quiet', '--no-tags', ...options, '--end-of-options', 'origin', ...refs];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await askOrigin(context, args);
      return true;
    } catch (error) {
      if (isLockContention(error) && attempt < LOCK_RETRIES) {
        const delay = LOCK_DELAY_MS * 2 ** attempt;
        context.logger.debug(
          `git fetch met a lock held by another git process: retrying in ${delay} ms`,
        );
        await context.sleep(delay);
        continue;
      }
      context.logger.debug(`git fetch of ${refs.join(' ')} failed: ${outputOf(error)}`);
      return false;
    }
  }
}

/** The commit `ref` names in the local repository, else `undefined`. */
async function commitOf(context: Context, ref: string): Promise<string | undefined> {
  try {
    const sha = (
      await context.git(
        ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
        context.cwd,
      )
    ).trim();
    return isFullCommit(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

async function firstCommitOf(
  context: Context,
  refs: readonly string[],
): Promise<string | undefined> {
  for (const ref of refs) {
    const sha = await commitOf(context, ref);
    if (sha !== undefined) return sha;
  }
  return undefined;
}

/** Fetches the first of `refs` origin gives into `target`, and returns it. */
async function fetchFirst(
  context: Context,
  options: readonly string[],
  refs: readonly string[],
  target: string,
): Promise<string | undefined> {
  for (const ref of refs) {
    if (await fetchFromOrigin(context, options, [`${ref}:${target}`])) return ref;
  }
  return undefined;
}

/**
 * The merge base of `commit` (else the fetched head branch) and the base branch. In a shallow
 * clone both are fetched deeper and deeper ({@link DEPTHS}) until one is found or the time is over; a branch origin does not give is read from the local history.
 */
async function mergeBaseOf(
  context: Context,
  input: { commit: string; branch: string; baseBranch: string },
  shallow: boolean,
): Promise<string> {
  const { commit, branch, baseBranch } = input;
  if (UNSAFE_BRANCH.test(baseBranch)) {
    throw new HistoryProblem('git accepts no branch with the name of the base branch');
  }
  const depths: (number | undefined)[] = shallow ? DEPTHS : [undefined];
  let headRefs = [commit, ...(UNSAFE_BRANCH.test(branch) || branch === baseBranch ? [] : [branch])];
  if (!shallow && (await commitOf(context, commit)) !== undefined) headRefs = [];
  let headFetched = false;
  let baseFetched = false;
  let baseFetchable = true;
  for (const depth of depths) {
    const options = ['--force', ...(depth === undefined ? [] : ['--depth', String(depth)])];
    const headRef = await fetchFirst(context, options, headRefs, HEAD_REF);
    headRefs = headRef === undefined ? [] : [headRef];
    headFetched ||= headRef !== undefined;
    if (baseFetchable) {
      baseFetchable = await fetchFromOrigin(context, options, [`${baseBranch}:${BASE_REF}`]);
      baseFetched ||= baseFetchable;
    }
    const head = await firstCommitOf(context, headFetched ? [commit, HEAD_REF] : [commit]);
    const base = await firstCommitOf(
      context,
      baseFetched ? [BASE_REF] : [`refs/remotes/origin/${baseBranch}`, baseBranch],
    );
    if (head === undefined || base === undefined) {
      throw new HistoryProblem(
        `the git history has no commit of ${head === undefined ? branch : baseBranch}, and origin gives none`,
      );
    }
    try {
      const mergeBase = (
        await context.git(['merge-base', '--end-of-options', head, base], context.cwd)
      ).trim();
      if (isFullCommit(mergeBase)) return mergeBase;
    } catch (error) {
      context.logger.debug(`git merge-base found none yet: ${outputOf(error)}`);
    }
    if ((headRefs.length === 0 && !baseFetchable) || context.timeLeft() <= 0) break;
  }
  throw new HistoryProblem(
    `${branch} and ${baseBranch} share no commit in the git history: check the base branch, or fetch the whole history (fetch-depth: 0 in actions/checkout)`,
  );
}

/**
 * The first parent of `merge` when it is what is checked out and it merges `commit`. The raw
 * commit is read, since a shallow clone hides the parents of its last commit from every other read.
 */
async function testMergeParentOf(
  context: Context,
  merge: string,
  commit: string,
): Promise<string | undefined> {
  if (merge === commit || (await commitOf(context, 'HEAD')) !== merge) return undefined;
  let raw: string;
  try {
    raw = await context.git(['cat-file', 'commit', 'HEAD'], context.cwd);
  } catch (error) {
    context.logger.debug(`git cat-file of the merge commit failed: ${outputOf(error)}`);
    return undefined;
  }
  const [headers = ''] = raw.split('\n\n');
  const parents = [...headers.matchAll(/^parent ([0-9a-f]+)$/gm)].map(([, sha]) => sha);
  return parents.length === 2 && parents[1] === commit ? parents[0] : undefined;
}

/** The default branch as the remote says it, else the `main` or `master` the repository has. */
async function defaultBranchOf(context: Context): Promise<string | undefined> {
  const reads: [args: string[], branch: RegExp][] = [
    [['symbolic-ref', '--quiet', ORIGIN_HEAD], /^refs\/remotes\/origin\/(\S+)$/m],
    [['ls-remote', '--symref', 'origin', 'HEAD'], /^ref: refs\/heads\/(\S+)\tHEAD$/m],
  ];
  for (const [args, pattern] of reads) {
    try {
      const output = await (args[0] === 'ls-remote'
        ? askOrigin(context, args)
        : context.git(args, context.cwd));
      const branch = pattern.exec(output)?.[1];
      if (branch !== undefined) return branch;
    } catch (error) {
      context.logger.debug(`git ${args[0] ?? ''} names no default branch: ${outputOf(error)}`);
    }
  }
  for (const branch of ['main', 'master']) {
    const refs = [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`];
    if ((await firstCommitOf(context, refs)) !== undefined) return branch;
  }
  return undefined;
}

/** `start` and its ancestors in the local history, closest first, at most `max`. */
async function localHistoryFrom(context: Context, start: string): Promise<string[]> {
  let output: string;
  try {
    output = await context.git(
      ['log', '--format=%H', `--max-count=${context.max}`, '--end-of-options', start, '--'],
      context.cwd,
    );
  } catch (error) {
    context.logger.debug(`git log of ${start} failed: ${outputOf(error)}`);
    throw new HistoryProblem(`the git history has no commit ${start}`);
  }
  const commits = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (commits.length === 0 || !commits.every(isFullCommit)) {
    throw new HistoryProblem(`git lists no history of the commit ${start}`);
  }
  return commits.slice(0, context.max);
}

/**
 * `start` and its ancestors, closest first, at most `max`. In a shallow clone they are fetched deeper and deeper, from
 * `branch` when origin gives no commit by its SHA, until the history or the time is over: then what there is counts.
 */
async function historyFrom(
  context: Context,
  start: string,
  branch: string,
  shallow: boolean,
): Promise<string[]> {
  if (!shallow) return localHistoryFrom(context, start);
  const depths = new Set(
    DEPTHS.filter((depth) => depth >= HISTORY_DEPTH).map((depth) => Math.min(depth, context.max)),
  );
  let refs = [start, ...(UNSAFE_BRANCH.test(branch) ? [] : [branch])];
  let commits: string[] | undefined;
  for (const depth of depths) {
    if (commits !== undefined && context.timeLeft() <= 0) break;
    let given: string | undefined;
    for (const ref of refs) {
      if (!(await fetchFromOrigin(context, [`--depth=${depth}`], [ref]))) continue;
      given = ref;
      break;
    }
    if (given === undefined && commits !== undefined) break;
    commits = await localHistoryFrom(context, start);
    if (given === undefined || commits.length < depth) break;
    refs = [given];
  }
  return commits ?? localHistoryFrom(context, start);
}

async function findParentCommits(input: SnapParentCommitsInput, git: GitRunner): Promise<string[]> {
  const now = input.now ?? Date.now;
  const began = now();
  const context: Context = {
    timeLeft: () => DEEPENING_MS - (now() - began),
    cwd: input.cwd,
    git,
    max: input.max ?? SNAP_PARENT_COMMITS_MAX,
    logger: input.logger,
    sleep: input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  };
  const commit = input.commit.toLowerCase();
  if (!isFullCommit(commit)) throw new HistoryProblem('the commit is no full SHA');
  let shallow: boolean;
  try {
    shallow = (await git(['rev-parse', '--is-shallow-repository'], input.cwd)).trim() === 'true';
  } catch (error) {
    input.logger.debug(`git cannot read the checkout: ${outputOf(error)}`);
    throw new HistoryProblem(
      'git is missing or this is no git checkout: upload from the checkout of the repository',
    );
  }
  const { branch, pullRequest = false, from } = input;
  if (from !== undefined) {
    if (!shallow && (await commitOf(context, from)) === undefined) {
      await fetchFromOrigin(context, [], [from]);
    }
    return await historyFrom(context, from, input.baseBranch ?? branch, shallow);
  }
  const baseBranch =
    input.baseBranch ??
    input.defaultBranch ??
    (await defaultBranchOf(context)) ??
    input.fallbackBranch;
  if (baseBranch === undefined) {
    throw new HistoryProblem(
      'the default branch of the repository is not known: set PROBARA_SNAP_BASE_BRANCH',
    );
  }
  const testMergeParent =
    input.testMerge === undefined
      ? undefined
      : await testMergeParentOf(context, input.testMerge.toLowerCase(), commit);
  let start = testMergeParent;
  if (start === undefined && baseBranch === branch && !pullRequest) {
    if ((await commitOf(context, commit)) === undefined) {
      throw new HistoryProblem(`the git history has no commit ${commit}`);
    }
    start = commit;
  }
  start ??= await mergeBaseOf(context, { commit, branch, baseBranch }, shallow);
  const commits = await historyFrom(context, start, baseBranch, shallow);
  input.logger.debug(`Snap looks for the baseline among ${commits.length} commits from ${start}`);
  return commits;
}

/** The title and the author of `commit`, when the local history has it: it is never fetched. */
export async function snapCommitDetails(
  commit: string,
  cwd: string,
  git: GitRunner = runGit,
): Promise<SnapCommitDetails | undefined> {
  try {
    const output = await git(
      ['log', '-1', '--no-show-signature', '--format=%an%x00%B', '--end-of-options', commit, '--'],
      cwd,
    );
    const [author = '', message = ''] = output.split('\0');
    const title = message.split('\n', 1)[0]?.trim() ?? '';
    const authorName = author.trim();
    return title === '' || authorName === '' ? undefined : { title, authorName };
  } catch {
    return undefined;
  }
}

const cache = new WeakMap<GitRunner, Map<string, Promise<string[] | undefined>>>();

/**
 * The commits Probara Snap picks the baseline build among: the merge base of `commit` and the base
 * branch, else the default branch (`commit` itself on that branch), then its ancestors, closest
 * first, at most as many as the API accepts. A shallow clone is deepened for them, for about a minute. The own commits of another branch are never among them: their builds hold
 * changes nobody accepted. Read once per checkout, commit and branches in a process. Never rejects:
 * when git is missing, the directory is no checkout or no merge base is found, it warns once and
 * resolves `undefined`, since a build without a baseline is better than no build.
 */
export function snapParentCommits(input: SnapParentCommitsInput): Promise<string[] | undefined> {
  const git = input.git ?? runGit;
  let runs = cache.get(git);
  if (runs === undefined) {
    runs = new Map();
    cache.set(git, runs);
  }
  const key = JSON.stringify([
    input.cwd,
    input.commit,
    input.branch,
    input.baseBranch,
    input.defaultBranch,
    input.fallbackBranch,
    input.from,
    input.pullRequest,
    input.testMerge,
    input.max,
  ]);
  let found = runs.get(key);
  if (found === undefined) {
    found = findParentCommits(input, git).catch((error: unknown) => {
      const reason = error instanceof HistoryProblem ? error.message : outputOf(error);
      input.logger.warn(`The Snap build may get no baseline to compare with: ${reason}`);
      return undefined;
    });
    runs.set(key, found);
  }
  return found;
}
