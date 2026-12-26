/**
 * The Probara Snap settings every adapter and the CLI share: whether a run takes part, the name of
 * its build, and the nonce its machines share. One resolution, so the machines that send a build
 * and the command that finalizes it name the same build.
 */
import { envReader, positiveInteger } from './ci.js';
import { resolveBooleanSetting, resolveTextSetting } from './config.js';
import type { Logger } from './logger.js';
import { resolveSnapBuildOptions, type SnapBuildOptionsResolution } from './snap-build-options.js';
import { detectSnapCiSource } from './snap-ci.js';
import { snapDefaultsProblem, type SnapCaptureDefaults } from './snap-defaults.js';
import type { SnapDiff } from './snap-options.js';
import type { SnapSummary } from './snap.js';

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
  /** `PROBARA_SNAP_MODE`: `ci` or `monitoring`. */
  snapMode?: unknown;
  /** `PROBARA_SNAP_SUBSET`: only a part of the tests ran. */
  snapSubset?: unknown;
  /** `PROBARA_SNAP_SKIPPED`: the run takes no screenshots. */
  snapSkipped?: unknown;
  /** `PROBARA_SNAP_REFERENCE_BRANCH`: the branch to compare with instead of the base branch. */
  snapReferenceBranch?: unknown;
  /** `PROBARA_SNAP_REFERENCE_COMMIT`: the commit to compare with. */
  snapReferenceCommit?: unknown;
  /** `PROBARA_SNAP_DIFF`: how the images of the build are compared. */
  snapDiff?: unknown;
  /** `PROBARA_SNAP_ALLOW_EMPTY`: a run that took no screenshot sends its build. */
  snapAllowEmpty?: unknown;
  /** `PROBARA_SNAP_DEFAULTS`: the capture options of every screenshot, as JSON in the variable. */
  snapDefaults?: unknown;
  /** `PROBARA_SNAP_OUTPUT`: the folder the screenshots are saved in instead of sent. */
  snapOutput?: unknown;
  /** `PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE`: the run fails when its screenshots are not sent. */
  snapFailOnUploadFailure?: unknown;
}

/** The Snap options every adapter documents the same way, each over its variable. */
export interface SnapAdapterOptions {
  /**
   * `PROBARA_SNAP_MODE`: `ci` compares the Probara Snap build with the git history, `monitoring` with the latest
   * accepted monitoring build of the same name. Defaults to `ci`.
   */
  snapMode?: 'ci' | 'monitoring' | undefined;
  /**
   * `PROBARA_SNAP_SUBSET`: only a part of the tests ran, so the screenshots the build does not hold are skipped, not
   * removed. Detected when the command of the run picks its tests by what changed or failed; `false` says the run is whole.
   */
  snapSubset?: boolean | undefined;
  /** `PROBARA_SNAP_SKIPPED`: the run takes no screenshots, and its Probara Snap build passes at once. */
  snapSkipped?: boolean | undefined;
  /** `PROBARA_SNAP_REFERENCE_BRANCH`: the branch the Probara Snap build is compared with instead of the base branch. */
  snapReferenceBranch?: string | undefined;
  /** `PROBARA_SNAP_REFERENCE_COMMIT`: the commit the Probara Snap build is compared with, a full SHA. */
  snapReferenceCommit?: string | undefined;
  /**
   * `PROBARA_SNAP_DIFF`: how the screenshots of the run are compared, a preset (`tolerant`) or `{ detectors }` (JSON in
   * the variable), instead of the setting of the project. The `diff` of a screenshot wins over it.
   */
  snapDiff?: SnapDiff | undefined;
  /**
   * `PROBARA_SNAP_DEFAULTS`: capture options of every screenshot of the run (`hide`, `mask`, `css`, `fullPage`…), JSON in
   * the variable. An option of a screenshot wins over its default.
   */
  snapDefaults?: SnapCaptureDefaults | undefined;
  /**
   * `PROBARA_SNAP_ALLOW_EMPTY`: a run that took no screenshot sends its Probara Snap build all the same, in which every
   * screenshot of the baseline is removed. Defaults to `false`: it sends none.
   */
  snapAllowEmpty?: boolean | undefined;
  /**
   * `PROBARA_SNAP_OUTPUT`: save the Probara Snap screenshots in this folder, with what is said of each, instead of sending
   * them. `probara snap upload <folder>` sends them later, from a run whose tests came from a cache too.
   */
  snapOutput?: string | undefined;
  /**
   * `PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE`: the run fails when its Probara Snap screenshots cannot be sent. Every test keeps
   * its own result. Defaults to `false`: the failure is logged. A run with `snap: false`, or that took none, does not fail.
   */
  snapFailOnUploadFailure?: boolean | undefined;
}

const SNAP_OPTIONS: Readonly<Record<keyof SnapSettingsInput, true>> = {
  snap: true,
  snapBuildName: true,
  snapNonce: true,
  snapBaseBranch: true,
  snapPullRequest: true,
  snapMode: true,
  snapSubset: true,
  snapSkipped: true,
  snapReferenceBranch: true,
  snapReferenceCommit: true,
  snapDiff: true,
  snapAllowEmpty: true,
  snapDefaults: true,
  snapOutput: true,
  snapFailOnUploadFailure: true,
};

/** Tells the options {@link resolveSnapSettings} reads from the others of an adapter. */
export function splitSnapOptions<T extends object>(
  options: T,
): { snap: SnapSettingsInput; rest: Omit<T, keyof SnapSettingsInput> } {
  const entries = Object.entries(options);
  const pick = (own: boolean) =>
    Object.fromEntries(entries.filter(([name]) => Object.hasOwn(SNAP_OPTIONS, name) === own));
  return { snap: pick(true), rest: pick(false) as Omit<T, keyof SnapSettingsInput> };
}

export interface SnapSettings extends Omit<SnapBuildOptionsResolution, 'problems'> {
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
  /** The folder the screenshots are saved in instead of sent. */
  output?: string;
  /** The capture options of every screenshot, which the adapter hands to its tests. */
  defaults?: SnapCaptureDefaults;
  /** The run fails when its screenshots are not sent (see `snapFailure` of an adapter's setup): never with `snap: false`. */
  failOnUploadFailure?: boolean;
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

/** Resolves the capture defaults of a run: the option, else `PROBARA_SNAP_DEFAULTS`, as JSON. */
export function resolveSnapDefaults(
  option: unknown,
  env: Env = process.env,
): { value?: SnapCaptureDefaults; problem?: string } {
  const variable = envReader(env)('PROBARA_SNAP_DEFAULTS');
  const label = option === undefined ? 'PROBARA_SNAP_DEFAULTS' : 'snapDefaults';
  let given = option;
  if (given === undefined) {
    if (variable === undefined) return {};
    try {
      given = JSON.parse(variable);
    } catch {
      return { problem: `${label} must be an object of capture options, as JSON` };
    }
  }
  const problem = snapDefaultsProblem(given);
  if (problem === undefined) return { value: given as SnapCaptureDefaults };
  return { problem: `${label}${problem.startsWith('must be an object') ? '' : ':'} ${problem}` };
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
  const output = resolveTextSetting(input.snapOutput, 'snapOutput', 'PROBARA_SNAP_OUTPUT', env);
  const defaults = resolveSnapDefaults(input.snapDefaults, env);
  const failOnUploadFailure = resolveBooleanSetting(
    input.snapFailOnUploadFailure,
    'snapFailOnUploadFailure',
    'PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE',
    env,
  );
  const { problems, ...build } = resolveSnapBuildOptions(
    {
      mode: input.snapMode,
      subset: input.snapSubset,
      skipped: input.snapSkipped,
      referenceBranch: input.snapReferenceBranch,
      referenceCommit: input.snapReferenceCommit,
      diff: input.snapDiff,
      allowEmpty: input.snapAllowEmpty,
    },
    env,
    (name) => `snap${name.charAt(0).toUpperCase()}${name.slice(1)}`,
  );
  return {
    snap: snap.value ?? false,
    ...(buildName.value === undefined ? {} : { buildName: buildName.value }),
    ...(nonce.value === undefined ? {} : { nonce: nonce.value }),
    ...(baseBranch.value === undefined ? {} : { baseBranch: baseBranch.value }),
    ...(pullRequest.value === undefined ? {} : { pullRequest: pullRequest.value }),
    ...(output.value === undefined ? {} : { output: output.value }),
    ...(defaults.value === undefined ? {} : { defaults: defaults.value }),
    ...(failOnUploadFailure.value === undefined
      ? {}
      : { failOnUploadFailure: failOnUploadFailure.value && snap.value !== false }),
    ...build,
    problems: [
      snap.problem,
      buildName.problem,
      nonce.problem,
      baseBranch.problem,
      pullRequest.problem,
      output.problem,
      defaults.problem,
      failOnUploadFailure.problem,
      ...problems,
    ].filter((problem) => problem !== undefined),
  };
}

/** The part of the settings `uploadSnapScreenshots` takes, as it takes it. */
export function snapUploadSettings(settings: SnapSettings): Omit<
  SnapSettings,
  'snap' | 'problems' | 'failOnUploadFailure' | 'defaults'
> & {
  required?: true;
} {
  const own: readonly string[] = ['snap', 'problems', 'failOnUploadFailure', 'defaults'];
  return {
    ...Object.fromEntries(Object.entries(settings).filter(([name]) => !own.includes(name))),
    ...(settings.failOnUploadFailure === true ? { required: true } : {}),
  };
}

/** What `resolveAdapterSetup` needs to know of the settings. */
export function snapSetupOf({ snap, output, failOnUploadFailure, problems }: SnapSettings): {
  snap: boolean;
  snapOffline: boolean;
  snapRequired: boolean;
  snapProblems: readonly string[];
} {
  const saves = output !== undefined;
  const snapRequired = failOnUploadFailure === true;
  return {
    snap: snap || saves || snapRequired,
    snapOffline: saves || snapRequired,
    snapRequired,
    snapProblems: problems,
  };
}

/** Why a run that must send its screenshots fails: they were not sent, or a setting turned it off. */
export function snapUploadFailure(
  problems: readonly string[],
  summary: Pick<SnapSummary, 'status' | 'error'> | undefined,
): string | undefined {
  const failure = summary?.status === 'failed' ? (summary.error?.message ?? 'unknown') : undefined;
  const reason = problems.length > 0 ? problems.join('; ') : failure;
  return reason === undefined
    ? undefined
    : `The run fails because its Snap screenshots were not sent (snapFailOnUploadFailure): ${reason}`;
}

/** How the command of a run picks its tests, each as its user wrote it (`--last-failed`). */
export interface SnapTestSelection {
  /** By what changed or failed: it picks other tests each time. */
  varying?: string | undefined;
  /** By name, file or tag: it may be the whole visual suite of every run, or a part of it. */
  fixed?: string | undefined;
}

/**
 * Whether the build is a subset: what was set, else whether the run picks its tests by what changed
 * or failed. A run that filters them by name or file is not taken for one, since a command that
 * always does would never have a baseline: the log says what to set.
 */
export function resolveSnapSubset(
  chosen: boolean | undefined,
  { varying, fixed }: SnapTestSelection,
  logger?: Logger,
): boolean | undefined {
  if (chosen !== undefined) return chosen;
  if (varying !== undefined) {
    logger?.info(
      `${varying} ran a part of the tests: the Snap build is a subset, so the screenshots it does not hold are skipped, not removed (snapSubset: false when it ran them all)`,
    );
    return true;
  }
  if (fixed !== undefined) {
    logger?.info(
      `${fixed} filters the tests of this run: when it leaves out a part of the visual tests, set snapSubset: true (PROBARA_SNAP_SUBSET=true), or their screenshots count as removed. snapSubset: false hides this line`,
    );
  }
  return undefined;
}

/**
 * Warns that a run of a part of the tests took no screenshot and sends no build, since a check that requires it would
 * wait for good: a run whose `subset` was set, or one that picks its tests by what changed or failed and has any Snap
 * option. Without one, nothing says that the project has visual tests.
 */
export function warnUnsentSnapSubset(
  settings: Readonly<{ [Name in keyof SnapSettings]?: SnapSettings[Name] | undefined }>,
  { varying }: SnapTestSelection,
  { remedy, buildNames = [] }: { remedy: string; buildNames?: readonly string[] },
  logger: Logger | undefined,
): void {
  const { subset } = settings;
  const usesSnap = Object.values(settings).some((value) => value !== undefined);
  if (subset === false || !(subset === true || (varying !== undefined && usesSnap))) return;
  const names = buildNames.map((name) => ` "${name}"`).join(',');
  logger?.warn(
    `${varying ?? 'snapSubset'}: no visual test${names === '' ? '' : ' of it'} ran, so no Snap build${names} was sent, and a required check would keep waiting for it: ${remedy} to send it without screenshots`,
  );
}

/**
 * The nonce the machines of one run join a build by: the one that was set (`nonce`, else
 * `PROBARA_SNAP_NONCE`), else what the CI gives (the run id and attempt on GitHub Actions, else the provider's pipeline id).
 */
export function snapNonceOf(nonce: string | undefined, env: Env = process.env): string | undefined {
  return nonce ?? envReader(env)('PROBARA_SNAP_NONCE') ?? detectSnapCiSource(env).snapNonce;
}
