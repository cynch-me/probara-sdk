/** The reporter's options: core's, plus the settings only a Playwright reporter has. */
import type { FullConfig, TestCase } from '@playwright/test/reporter';
import {
  resolveAdapterSetup,
  resolveBooleanSetting,
  resolveSnapSettings,
  snapSetupOf,
  snapUploadSettings,
  splitSnapOptions,
  type AdapterSetup,
  type ProbaraOptions,
  type RuntimeOptions,
  type SnapAdapterOptions,
  type SnapCaptureDefaults,
} from '@probara/core';
import { VERSION } from './version.js';

/** Sent first in the User-Agent. */
export const CLIENT_NAME = `probara-playwright-reporter/${VERSION}`;

/**
 * The options of `['@probara/playwright-reporter', options]` in `playwright.config`: every option of
 * `@probara/core` under the same name, and `captureOutput`. Each falls back to its `PROBARA_*`
 * variable, then to its default.
 */
export interface ProbaraPlaywrightOptions
  extends ProbaraOptions, RuntimeOptions, SnapAdapterOptions {
  /** `PROBARA_CAPTURE_OUTPUT`: attach each attempt's stdout and stderr. Defaults to `false`. */
  captureOutput?: boolean | undefined;
  /**
   * `PROBARA_SNAP`: this run takes part in Probara Snap. A sharded run needs it in every shard: a
   * shard then tells Probara it is done even without a screenshot, so the build completes.
   * Defaults to `false`: a run without shards sends the screenshots it took either way.
   */
  snap?: boolean | undefined;
  /**
   * `PROBARA_SNAP_BUILD_NAME`: the name of the Probara Snap build the screenshots of
   * `probaraSnap` go to, when one run uploads several builds. Defaults to Probara's `default`. A
   * {@link SnapBuildNames} gives each test the build its screenshots go to.
   */
  snapBuildName?: string | SnapBuildNames | undefined;
  /**
   * `PROBARA_SNAP_SCREENSHOTS`, defaults to `false`: send the screenshots Playwright takes by itself (`screenshot: 'on'`
   * or `'only-on-failure'` in `use`) to Probara Snap too, each named after its test.
   */
  snapScreenshots?: boolean | undefined;
  /**
   * `PROBARA_SNAP_NONCE`: what the shards of one CI run share, so their screenshots join one
   * Probara Snap build. In a sharded run it defaults to what the CI gives (the run id and attempt on
   * GitHub Actions, else the provider's pipeline id). Set in a run without `--shard`, the run joins
   * the build of the nonce, which `probara snap finalize` completes.
   */
  snapNonce?: string | undefined;
  /**
   * `PROBARA_SNAP_BASE_BRANCH`: the branch the Probara Snap build is compared with. Defaults to the one the
   * pull request targets, else to the default branch of the repository.
   */
  snapBaseBranch?: string | undefined;
  /**
   * `PROBARA_SNAP_PULL_REQUEST`: the number of the pull or merge request of the Probara Snap build, or `false`
   * for none. Defaults to what the CI says.
   */
  snapPullRequest?: number | false | undefined;
}

/** The Snap builds of one run, chosen by test. */
export interface SnapBuildNames {
  /** Every name `get` answers: a sharded run completes the build of each of them in every shard. */
  values: readonly string[];
  /** The build the screenshots of `test` go to. */
  get: (test: TestCase) => string;
}

function isSnapBuildNames(value: unknown): value is SnapBuildNames {
  if (typeof value !== 'object' || value === null) return false;
  const { values, get } = value as Partial<Record<keyof SnapBuildNames, unknown>>;
  return (
    typeof get === 'function' &&
    Array.isArray(values) &&
    values.length > 0 &&
    values.every((name) => typeof name === 'string' && name.trim() !== '')
  );
}

const BUILD_NAME_PROBLEM =
  'snapBuildName must be a string, or { values, get } with at least one build name in values';

/** What the reporter needs once Playwright began the run: core's adapter setup, and its own. */
export interface Setup extends AdapterSetup {
  captureOutput: boolean;
  snap: boolean;
  /** Whether the screenshots Playwright takes by itself go to Probara Snap too. */
  snapScreenshots: boolean;
  /** The names of the builds, one for a name that was set, none for Probara's default. */
  snapBuildNames: readonly string[];
  /** The build of a test, when it depends on it. */
  snapBuildNameOf?: SnapBuildNames['get'];
  /** The Snap options as core's upload takes them, the build name aside. */
  snapUpload: Omit<ReturnType<typeof snapUploadSettings>, 'buildName'>;
  /** The capture options of every screenshot of the run. */
  snapDefaults: SnapCaptureDefaults | undefined;
}

/** Options Playwright adds to every reporter's (`configDir`, `_mode`...): never core's. */
function isPlaywrightOption(name: string): boolean {
  return name === 'configDir' || name.startsWith('_');
}

/**
 * Whether the user asked for `repeatNewTests`. Playwright needs `repeatEach` for it, which a project
 * may already use for something else (`not-asked`): its copies are only touched when the option or its
 * variable says so. The config makes the copies for the option, so a variable that turns it off for a
 * run wins here, and the copies are left out (`turned-off`).
 */
export function repeatNewTestsRequest(
  options: ProbaraPlaywrightOptions,
): 'asked' | 'turned-off' | 'not-asked' {
  const env = options.env ?? process.env;
  const resolved = (option: unknown) =>
    resolveBooleanSetting(option, 'repeatNewTests', 'PROBARA_REPEAT_NEW_TESTS', env).value;
  if (resolved(options.repeatNewTests) !== true) return 'not-asked';
  return resolved(undefined) === false ? 'turned-off' : 'asked';
}

/**
 * The core options of a run: the reporter options, with `rootDir` defaulting to Playwright's (the
 * directory the JUnit reporter's paths are relative to), the reporter's client name, and a logger on
 * stderr (stdout belongs to Playwright's own reporters).
 */
export function resolveSetup(
  options: ProbaraPlaywrightOptions,
  config: Pick<FullConfig, 'rootDir'> & Partial<Pick<FullConfig, 'shard' | 'version'>>,
): Setup {
  const { rootDir, shard, version } = config;
  const { snapBuildName } = options;
  const { snap: snapOptions, rest: others } = splitSnapOptions(options);
  const { captureOutput: captureOption, snapScreenshots: screenshotsOption, ...rest } = others;
  const own = Object.fromEntries(
    Object.entries(rest).filter(([name]) => !isPlaywrightOption(name)),
  ) as ProbaraOptions & RuntimeOptions;
  const env = own.env ?? process.env;
  const capture = resolveBooleanSetting(
    captureOption,
    'captureOutput',
    'PROBARA_CAPTURE_OUTPUT',
    env,
  );
  const screenshots = resolveBooleanSetting(
    screenshotsOption,
    'snapScreenshots',
    'PROBARA_SNAP_SCREENSHOTS',
    env,
  );
  const byTest = isSnapBuildNames(snapBuildName) ? snapBuildName : undefined;
  const wrongName = typeof snapBuildName === 'object' && byTest === undefined;
  const snap = resolveSnapSettings(
    {
      ...snapOptions,
      snapBuildName: typeof snapBuildName === 'object' ? undefined : snapBuildName,
    },
    env,
  );
  const { buildName, ...snapUpload } = snapUploadSettings(snap);
  const setup = resolveAdapterSetup(own, {
    rootDir,
    clientName: CLIENT_NAME,
    upload: {
      framework: version === undefined || version === '' ? 'playwright' : `playwright ${version}`,
      ...(shard === null || shard === undefined
        ? {}
        : { shard: `${shard.current}/${shard.total}` }),
    },
    ...snapSetupOf(snap),
    snapProblems: [
      ...(wrongName ? [BUILD_NAME_PROBLEM] : []),
      ...snap.problems,
      ...(screenshots.problem === undefined ? [] : [screenshots.problem]),
    ],
    adapterProblems: capture.problem === undefined ? [] : [capture.problem],
  });
  return {
    ...setup,
    captureOutput: capture.value ?? false,
    snap: snap.snap,
    snapScreenshots: screenshots.value ?? false,
    snapBuildNames:
      byTest === undefined
        ? buildName === undefined
          ? []
          : [buildName]
        : [...new Set(byTest.values)],
    ...(byTest === undefined ? {} : { snapBuildNameOf: (test) => byTest.get(test) }),
    snapUpload,
    snapDefaults: snap.defaults,
  };
}
