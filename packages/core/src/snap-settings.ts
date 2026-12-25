/**
 * The Probara Snap settings every adapter and the CLI share: whether a run takes part, the name of
 * its build, and the nonce its machines share. One resolution, so the machines that send a build
 * and the command that finalizes it name the same build.
 */
import { envReader, positiveInteger } from './ci.js';
import { resolveBooleanSetting, resolveTextSetting } from './config.js';
import { detectSnapCiSource } from './snap-ci.js';

type Env = Readonly<Record<string, string | undefined>>;

/** The Snap options of an adapter, as its user wrote them. */
export interface SnapSettingsInput {
  /** `PROBARA_SNAP`: the run takes part in Probara Snap. */
  snap?: unknown;
  /** `PROBARA_SNAP_BUILD_NAME`: the name of the build. */
  snapBuildName?: unknown;
  /** `PROBARA_SNAP_NONCE`: what the machines of one run share. */
  snapNonce?: unknown;
  /** `PROBARA_SNAP_BASE_BRANCH`: the branch the build is compared with. */
  snapBaseBranch?: unknown;
  /** `PROBARA_SNAP_PULL_REQUEST`: the number of the pull request, or `false` for none. */
  snapPullRequest?: unknown;
}

export interface SnapSettings {
  /** `false` unless the option or its variable turns it on. */
  snap: boolean;
  /** Probara's `default` when unset. */
  buildName?: string;
  /** The nonce that was set; {@link snapNonceOf} adds what the CI gives. */
  nonce?: string;
  /** What the pull request, else the repository says when unset. */
  baseBranch?: string;
  /** What the CI says when unset; `false` for a build of no pull request. */
  pullRequest?: number | false;
  /** The options of a wrong type, each named; to pass to `createReporter` as `adapterProblems`. */
  problems: string[];
}

/** The pull request setting of a build: its value, or the problem that makes it unusable. */
export interface PullRequestSettingResolution {
  /** `undefined` when neither the option nor the variable is set. */
  value?: number | false;
  /** Names the option or the variable at fault. */
  problem?: string;
}

/**
 * Resolves the pull request of a build: the option, else `PROBARA_SNAP_PULL_REQUEST`. A number, or
 * `false` for none, as a CI that says `false` outside a pull request passes it.
 */
export function resolvePullRequestSetting(
  option: unknown,
  label: string,
  env: Env = process.env,
): PullRequestSettingResolution {
  const variable = envReader(env)('PROBARA_SNAP_PULL_REQUEST');
  const given = option ?? variable;
  if (given === undefined) return {};
  const text = typeof given === 'object' ? '' : `${given as string | number | boolean}`.trim();
  if (text === 'false') return { value: false };
  const value = positiveInteger(text);
  return value === undefined
    ? {
        problem: `${option === undefined ? 'PROBARA_SNAP_PULL_REQUEST' : label} must be the number of a pull request, or false for none`,
      }
    : { value };
}

/** Resolves the Snap options with core's rules: the option, else its variable, trimmed. */
export function resolveSnapSettings(
  input: SnapSettingsInput,
  env: Env = process.env,
): SnapSettings {
  const snap = resolveBooleanSetting(input.snap, 'snap', 'PROBARA_SNAP', env);
  const buildName = resolveTextSetting(
    input.snapBuildName,
    'snapBuildName',
    'PROBARA_SNAP_BUILD_NAME',
    env,
  );
  const nonce = resolveTextSetting(input.snapNonce, 'snapNonce', 'PROBARA_SNAP_NONCE', env);
  const baseBranch = resolveTextSetting(
    input.snapBaseBranch,
    'snapBaseBranch',
    'PROBARA_SNAP_BASE_BRANCH',
    env,
  );
  const pullRequest = resolvePullRequestSetting(input.snapPullRequest, 'snapPullRequest', env);
  return {
    snap: snap.value ?? false,
    ...(buildName.value === undefined ? {} : { buildName: buildName.value }),
    ...(nonce.value === undefined ? {} : { nonce: nonce.value }),
    ...(baseBranch.value === undefined ? {} : { baseBranch: baseBranch.value }),
    ...(pullRequest.value === undefined ? {} : { pullRequest: pullRequest.value }),
    problems: [
      snap.problem,
      buildName.problem,
      nonce.problem,
      baseBranch.problem,
      pullRequest.problem,
    ].filter((problem) => problem !== undefined),
  };
}

/**
 * The nonce the machines of one run join a build by: the one that was set (`nonce`, else
 * `PROBARA_SNAP_NONCE`), else what the CI gives (the run id and attempt on GitHub Actions, else the provider's pipeline id).
 */
export function snapNonceOf(nonce: string | undefined, env: Env = process.env): string | undefined {
  return nonce ?? envReader(env)('PROBARA_SNAP_NONCE') ?? detectSnapCiSource(env).snapNonce;
}
