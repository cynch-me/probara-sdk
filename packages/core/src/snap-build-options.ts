/**
 * What a Probara Snap build is, besides its commit and its screenshots: a check or the watch of a live
 * site, the whole suite or a part of it, a run that takes no screenshots, and what it is compared
 * with. Every job of a build sends the same values, or Probara refuses the one that differs.
 */
import { envReader, positiveInteger, type Env } from './ci.js';
import { resolveBooleanSetting, resolveTextSetting } from './config.js';

/** The options of a Snap build, each over its variable. */
export interface SnapBuildOptions {
  /**
   * `PROBARA_SNAP_MODE`: `ci` compares with the git history, `monitoring` with the latest accepted
   * monitoring build of the same name, for a check of a live site. Defaults to `ci`.
   */
  mode?: 'ci' | 'monitoring' | undefined;
  /**
   * `PROBARA_SNAP_SUBSET`: only a part of the tests ran. The screenshots the build does not send are
   * skipped instead of removed, and the build is never a baseline.
   */
  subset?: boolean | undefined;
  /**
   * `PROBARA_SNAP_SKIPPED`: the run takes no screenshots. The build passes at once, with nothing to
   * compare: for a required check on a change that needs no visual test.
   */
  skipped?: boolean | undefined;
  /** `PROBARA_SNAP_REFERENCE_BRANCH`: the branch to compare with instead of the base branch. */
  referenceBranch?: string | undefined;
  /** `PROBARA_SNAP_REFERENCE_COMMIT`: the commit to compare with, a full SHA. */
  referenceCommit?: string | undefined;
  /**
   * `PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS`, separated by commas: the pull requests a merge queue
   * run tests together. Defaults to the one the queue branch of GitHub names.
   */
  mergeQueuePullRequests?: readonly number[] | undefined;
}

/** The {@link SnapBuildOptions} that were set, and the values that cannot be used, each named. */
export interface SnapBuildOptionsResolution {
  mode?: 'ci' | 'monitoring';
  subset?: boolean;
  skipped?: boolean;
  referenceBranch?: string;
  referenceCommit?: string;
  mergeQueuePullRequests?: number[];
  problems: string[];
}

/** The variable of each option. */
export const SNAP_BUILD_VARIABLES = {
  mode: 'PROBARA_SNAP_MODE',
  subset: 'PROBARA_SNAP_SUBSET',
  skipped: 'PROBARA_SNAP_SKIPPED',
  referenceBranch: 'PROBARA_SNAP_REFERENCE_BRANCH',
  referenceCommit: 'PROBARA_SNAP_REFERENCE_COMMIT',
  mergeQueuePullRequests: 'PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS',
} as const;

/** The name of one of the {@link SnapBuildOptions}. */
type OptionName = keyof typeof SNAP_BUILD_VARIABLES;

const FULL_COMMIT = /^[0-9a-f]{40}$/i;

/** The distinct pull request numbers of a list or a comma-separated text, else `undefined`. */
function pullRequestsOf(given: unknown): number[] | undefined {
  const parts: unknown[] = Array.isArray(given) ? given : String(given).split(',');
  const numbers = parts.map((part) =>
    typeof part === 'number' || typeof part === 'string'
      ? positiveInteger(String(part).trim())
      : undefined,
  );
  return numbers.every((number) => number !== undefined) ? [...new Set(numbers)] : undefined;
}

/**
 * Resolves the options of a build: each one, else its variable. `labelOf` is how the caller names
 * them in a problem, such as `snapMode` or `--mode`.
 */
export function resolveSnapBuildOptions(
  options: Readonly<Partial<Record<OptionName, unknown>>>,
  env: Env = process.env,
  labelOf: (name: OptionName) => string = (name) => name,
): SnapBuildOptionsResolution {
  const text = (name: OptionName) =>
    resolveTextSetting(options[name], labelOf(name), SNAP_BUILD_VARIABLES[name], env);
  const flag = (name: OptionName) =>
    resolveBooleanSetting(options[name], labelOf(name), SNAP_BUILD_VARIABLES[name], env);
  const sourceOf = (name: OptionName) =>
    options[name] === undefined ? SNAP_BUILD_VARIABLES[name] : labelOf(name);

  const mode = text('mode');
  const subset = flag('subset');
  const skipped = flag('skipped');
  const referenceBranch = text('referenceBranch');
  const referenceCommit = text('referenceCommit');
  const queue =
    options.mergeQueuePullRequests ?? envReader(env)(SNAP_BUILD_VARIABLES.mergeQueuePullRequests);
  const pullRequests = queue === undefined ? undefined : pullRequestsOf(queue);

  const known = mode.value === 'ci' || mode.value === 'monitoring' ? mode.value : undefined;
  const commit =
    referenceCommit.value !== undefined && FULL_COMMIT.test(referenceCommit.value)
      ? referenceCommit.value.toLowerCase()
      : undefined;
  const values = {
    mode: known,
    subset: subset.value,
    skipped: skipped.value,
    referenceBranch: referenceBranch.value,
    referenceCommit: commit,
    mergeQueuePullRequests: pullRequests,
  };
  return {
    ...Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)),
    problems: [
      mode.problem ??
        (mode.value === known ? undefined : `${sourceOf('mode')} must be ci or monitoring`),
      subset.problem,
      skipped.problem,
      referenceBranch.problem,
      referenceCommit.problem ??
        (referenceCommit.value !== undefined && commit === undefined
          ? `${sourceOf('referenceCommit')} must be a full 40-character SHA`
          : undefined),
      queue !== undefined && pullRequests === undefined
        ? `${sourceOf('mergeQueuePullRequests')} must be the numbers of pull requests, separated by commas`
        : undefined,
    ].filter((problem) => problem !== undefined),
  };
}
