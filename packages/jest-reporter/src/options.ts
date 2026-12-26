/** The reporter's options: core's, plus the settings only a Jest reporter has. */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  resolveAdapterSetup,
  resolveBooleanSetting,
  resolveUrlTemplateSetting,
  splitCoreOptions,
  type AdapterSetup,
  type ProbaraOptions,
  type RuntimeOptions,
  type UploadOptions,
} from '@probara/core';
import type { JestGlobalConfig } from './outcome.js';
import { VERSION } from './version.js';

/** Sent first in the User-Agent. */
export const CLIENT_NAME = `probara-jest-reporter/${VERSION}`;

/**
 * The options of `['@probara/jest-reporter', options]` in the Jest config: every option of
 * `@probara/core` under the same name, `keyIncludesFile`, `captureOutput`, `issueUrlTemplate` and `runCasesOnly`. Each falls back to its
 * `PROBARA_*` variable, then to its default.
 */
export interface ProbaraJestOptions extends ProbaraOptions, RuntimeOptions {
  /**
   * `PROBARA_KEY_INCLUDES_FILE`: start the automation key with the test file, like `probara import
   * junit` on jest-junit output written with `JEST_JUNIT_ADD_FILE_ATTRIBUTE=true`. `false` gives
   * the keys of jest-junit's default output, without the file. Defaults to `true`.
   */
  keyIncludesFile?: boolean | undefined;
  /**
   * `PROBARA_CAPTURE_OUTPUT`: attach what each attempt writes to the console as `stdout.log` and
   * `stderr.log`, like the Playwright reporter. Needs the setup file
   * (`setupFilesAfterEnv: ['@probara/jest-reporter/setup']`). Defaults to `false`.
   */
  captureOutput?: boolean | undefined;
  /**
   * `PROBARA_ISSUE_URL_TEMPLATE`: the URL each `probara.issue(id)` becomes, an http(s) URL with `%s`
   * where the URL-encoded id goes (`https://jira.example.com/browse/%s`); the link is named by the
   * id. Without it, issues are dropped with a warning.
   */
  issueUrlTemplate?: string | undefined;
  /**
   * `PROBARA_RUN_CASES_ONLY`: run only the tests of the cases of the run `run.ulid`
   * (`PROBARA_RUN_ULID`), matched by automation key or by a case id in their titles or describes
   * (never by `probara.id()`, which runs with the test, after the selection); the others are
   * skipped and not reported. Needs the setup file (`setupFilesAfterEnv:
   * ['@probara/jest-reporter/setup']`) and jest-circus, Jest's default test runner. When the cases
   * cannot be read, or the setup file cannot skip the tests of a file, every test (of that file)
   * runs and is reported, with a warning. Tests are skipped once Jest loaded their file: a file with
   * no test of the run still runs its module scope and its root `beforeAll`/`afterAll` hooks (only
   * the test bodies, and the hooks of describes with no test of the run, are skipped). When that
   * setup is expensive, also pass Jest a path filter (`jest tests/cart`) to leave such files out.
   * A test whose names hold `{displayName}` runs in every Jest project (the setup file cannot know
   * the project's name): it is reported only where its name with the project's matches a case, and
   * counted apart ("ran and not reported") elsewhere. Defaults to `false`.
   */
  runCasesOnly?: boolean | undefined;
}

/** What the reporter needs once Jest began the run: core's adapter setup, and its own. */
export interface Setup extends AdapterSetup {
  keyIncludesFile: boolean;
  captureOutput: boolean;
  /** What `probara.issue()` ids become (`issueUrlTemplate`); none when unset. */
  issueUrlTemplate: string | undefined;
  runCasesOnly: boolean;
  /** Problems of the options that leave reporting on, one line each. */
  warnings: string[];
}

/** What the upload says of Jest: its version, when the project can load it, and its shard. */
function uploadOf(rootDir: string, { shard }: JestGlobalConfig): UploadOptions {
  let framework = 'jest';
  try {
    const manifest: unknown = createRequire(join(rootDir, 'package.json'))('jest/package.json');
    const { version } = manifest as { version?: unknown };
    if (typeof version === 'string') framework = `jest ${version}`;
  } catch {
    // Jest is installed under another name, or runs from elsewhere: its version is not known.
  }
  const { shardIndex, shardCount } = shard ?? {};
  return {
    framework,
    ...(typeof shardIndex === 'number' && typeof shardCount === 'number'
      ? { shard: `${String(shardIndex)}/${String(shardCount)}` }
      : {}),
  };
}

/**
 * The core options of a run: the reporter options, with `rootDir` defaulting to `rootDir` (the
 * directory jest-junit's paths are relative to: the real path of the working directory), the
 * reporter's client name, and a logger on stderr (stdout belongs to Jest's own reporters). An option
 * it does not know is left out with a warning.
 */
export function resolveSetup(
  options: ProbaraJestOptions,
  rootDir: string,
  globalConfig: JestGlobalConfig = {},
): Setup {
  const {
    keyIncludesFile: keyOption,
    captureOutput: captureOption,
    issueUrlTemplate: templateOption,
    runCasesOnly: selectionOption,
    ...rest
  } = options;
  const { core, warnings } = splitCoreOptions(rest, '@probara/jest-reporter');
  const env = core.env ?? process.env;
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
  const setup = resolveAdapterSetup(core, {
    rootDir,
    clientName: CLIENT_NAME,
    upload: uploadOf(rootDir, globalConfig),
    adapterProblems: [
      keyIncludesFile.problem,
      captureOutput.problem,
      issueUrlTemplate.problem,
      runCasesOnly.problem,
    ].filter((problem) => problem !== undefined),
  });
  return {
    ...setup,
    keyIncludesFile: keyIncludesFile.value ?? true,
    captureOutput: captureOutput.value ?? false,
    issueUrlTemplate: issueUrlTemplate.value,
    runCasesOnly: runCasesOnly.value ?? false,
    warnings,
  };
}
