/** The reporter's options: core's, plus the settings only a Vitest reporter has. */
import {
  resolveAdapterSetup,
  resolveBooleanSetting,
  resolveSnapSettings,
  resolveUrlTemplateSetting,
  splitCoreOptions,
  type AdapterSetup,
  type ProbaraOptions,
  type RuntimeOptions,
} from '@probara/core';
import { probaraLogger, type LogSink } from './logger.js';
import { VERSION } from './version.js';

/** Sent first in the User-Agent. */
export const CLIENT_NAME = `probara-vitest-reporter/${VERSION}`;

/**
 * The options of `['@probara/vitest-reporter', options]` in the Vitest config: every option of
 * `@probara/core` under the same name, plus `keyIncludesFile`, `captureOutput`,
 * `attachScreenshots`, `issueUrlTemplate` and `runCasesOnly`. Each falls back to its `PROBARA_*`
 * variable, then to its default. Every one is read and checked when the reporter starts, and each
 * takes effect as its page in the docs describes.
 */
export interface ProbaraVitestOptions extends ProbaraOptions, RuntimeOptions {
  /**
   * `PROBARA_KEY_INCLUDES_FILE`: start the automation key with the test file, the key `probara
   * import junit` gives Vitest's JUnit output, with or without `addFileAttribute: true`, since that
   * output always names the file. `false` leaves the file out, for cases whose keys were made
   * without it (by hand or by another tool): no JUnit output of Vitest is keyed that way, so the
   * parity test checks `false` against core's key of the same test without its file (V-D22).
   * Defaults to `true`.
   */
  keyIncludesFile?: boolean | undefined;
  /**
   * `PROBARA_CAPTURE_OUTPUT`: attach what each attempt writes to the console as `stdout.log` and `stderr.log`
   * (`text/plain`), like the Jest and Playwright reporters. Vitest's `silent` and `onConsoleLog` only keep it from
   * printing a log: the reporters still receive it, so a silent run is captured too. The output of concurrent tests
   * is left out, since Vitest attributes it to the wrong test (Jest leaves it out too). Defaults to `false`.
   */
  captureOutput?: boolean | undefined;
  /**
   * `PROBARA_ATTACH_SCREENSHOTS`: attach the browser mode's failure screenshots to the attempt
   * that failed. `false` leaves them out. Defaults to `true`.
   */
  attachScreenshots?: boolean | undefined;
  /**
   * `PROBARA_ISSUE_URL_TEMPLATE`: the URL each `probara.issue(id)` becomes, an http(s) URL with `%s`
   * where the URL-encoded id goes (`https://jira.example.com/browse/%s`). Without it, issues are
   * dropped with a warning.
   */
  issueUrlTemplate?: string | undefined;
  /**
   * `PROBARA_RUN_CASES_ONLY`: run only the tests of the cases of the run `run.ulid`
   * (`PROBARA_RUN_ULID`), matched by automation key or by a case id in their names; the others
   * are skipped and not reported. Defaults to `false`.
   */
  runCasesOnly?: boolean | undefined;
  /**
   * `PROBARA_SNAP`: this run takes part in Probara Snap. A sharded run (`--shard`) needs it in every shard: a
   * shard then tells Probara it is done even without a screenshot, so the build completes. Defaults to `false`:
   * a run without shards sends the screenshots it took either way.
   */
  snap?: boolean | undefined;
  /**
   * `PROBARA_SNAP_BUILD_NAME`: the name of the Probara Snap build the screenshots of `probaraSnap` go to, when
   * one run uploads several builds. Defaults to Probara's `default`.
   */
  snapBuildName?: string | undefined;
  /**
   * `PROBARA_SNAP_NONCE`: what the shards of one CI run share, so their screenshots join one Probara Snap build.
   * In a sharded run it defaults to what the CI gives (the run id and attempt on GitHub Actions, else the provider's
   * pipeline id). Set in a run without `--shard`, the run joins the build of the nonce, which `probara snap finalize`
   * completes.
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

/** What the reporter needs once Vitest began: core's adapter setup, and its own. */
export interface Setup extends AdapterSetup {
  keyIncludesFile: boolean;
  captureOutput: boolean;
  attachScreenshots: boolean;
  /** What `probara.issue()` ids become (`issueUrlTemplate`); none when unset. */
  issueUrlTemplate: string | undefined;
  runCasesOnly: boolean;
  /** Whether the run takes part in Probara Snap (`snap`). */
  snap: boolean;
  /** The name of the Snap build (`snapBuildName`); Probara's default when unset. */
  snapBuildName: string | undefined;
  /** What the shards of the run share (`snapNonce`); the CI's when unset. */
  snapNonce: string | undefined;
  /** The branch the Snap build is compared with (`snapBaseBranch`); the CI's or the repository's when unset. */
  snapBaseBranch: string | undefined;
  /** The pull request of the Snap build (`snapPullRequest`); the CI's when unset, none when `false`. */
  snapPullRequest: number | false | undefined;
  /** Options the reporter does not know, one line each: reporting stays on. */
  warnings: string[];
}

/** What {@link resolveSetup} needs from Vitest: its root and its logger. */
export interface SetupContext {
  /** The Vitest root: the directory the test files are relative to, unless `rootDir` is set. */
  rootDir: string;
  /** Vitest's logger, where every `[probara]` line goes (see `logger.ts`). */
  sink: LogSink;
}

/**
 * The setup of a run: core's options with `rootDir` defaulting to the Vitest root, the reporter's
 * client name, and a logger on the Vitest sink (unless the options give one), plus the reporter's
 * own settings. An option it does not know is left out with a warning; a setting that is not valid
 * turns reporting off with an error, which core logs.
 */
export function resolveSetup(options: ProbaraVitestOptions, context: SetupContext): Setup {
  const {
    keyIncludesFile: keyOption,
    captureOutput: captureOption,
    attachScreenshots: screenshotsOption,
    issueUrlTemplate: templateOption,
    runCasesOnly: selectionOption,
    snap: snapOption,
    snapBuildName: buildNameOption,
    snapNonce: nonceOption,
    snapBaseBranch,
    snapPullRequest,
    ...rest
  } = options;
  const { core, warnings } = splitCoreOptions(rest, '@probara/vitest-reporter');
  const env = core.env ?? process.env;
  const debug = resolveBooleanSetting(core.debug, 'debug', 'PROBARA_DEBUG', env).value ?? false;
  const keyIncludesFile = resolveBooleanSetting(
    keyOption,
    'keyIncludesFile',
    'PROBARA_KEY_INCLUDES_FILE',
    env,
  );
  const captureOutput = resolveBooleanSetting(
    captureOption,
    'captureOutput',
    'PROBARA_CAPTURE_OUTPUT',
    env,
  );
  const attachScreenshots = resolveBooleanSetting(
    screenshotsOption,
    'attachScreenshots',
    'PROBARA_ATTACH_SCREENSHOTS',
    env,
  );
  const runCasesOnly = resolveBooleanSetting(
    selectionOption,
    'runCasesOnly',
    'PROBARA_RUN_CASES_ONLY',
    env,
  );
  const issueUrlTemplate = resolveUrlTemplateSetting(
    templateOption,
    'issueUrlTemplate',
    'PROBARA_ISSUE_URL_TEMPLATE',
    env,
  );
  const snap = resolveSnapSettings(
    {
      snap: snapOption,
      snapBuildName: buildNameOption,
      snapNonce: nonceOption,
      snapBaseBranch,
      snapPullRequest,
    },
    env,
  );
  const setup = resolveAdapterSetup(
    { ...core, logger: core.logger ?? probaraLogger(context.sink, debug) },
    {
      rootDir: context.rootDir,
      clientName: CLIENT_NAME,
      adapterProblems: [
        keyIncludesFile.problem,
        captureOutput.problem,
        attachScreenshots.problem,
        issueUrlTemplate.problem,
        runCasesOnly.problem,
        ...snap.problems,
      ].filter((problem) => problem !== undefined),
    },
  );
  return {
    ...setup,
    keyIncludesFile: keyIncludesFile.value ?? true,
    captureOutput: captureOutput.value ?? false,
    attachScreenshots: attachScreenshots.value ?? true,
    issueUrlTemplate: issueUrlTemplate.value,
    runCasesOnly: runCasesOnly.value ?? false,
    snap: snap.snap,
    snapBuildName: snap.buildName,
    snapNonce: snap.nonce,
    snapBaseBranch: snap.baseBranch,
    snapPullRequest: snap.pullRequest,
    warnings,
  };
}
