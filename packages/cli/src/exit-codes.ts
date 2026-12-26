/** The exit codes of every command. */
import type { CommandName } from './options.js';

/** Reported; or disabled by `PROBARA_ENABLED=false`; or a dry run. */
export const EXIT_OK = 0;
/**
 * Reporting to Probara failed at runtime. Re-running is not always safe: an import creates a new
 * run unless `--run-ulid` is given, and a failed create may have created a run.
 */
export const EXIT_REPORTING_FAILED = 1;
/** The release fails its gate: at least one criterion failed (`releases gate` only). */
export const EXIT_GATE_FAILED = 1;
/** A usage, configuration or input error: nothing was sent, fix the command. */
export const EXIT_USAGE = 2;
/**
 * A test failed or was blocked, or an unhandled error was left out (Vitest 5), and
 * `--fail-on-failed-tests` was given (1 and 2 win).
 */
export const EXIT_TESTS_FAILED = 3;
/** The Snap build has changes its review did not accept, and `--fail-on-changes` was given. */
export const EXIT_CHANGES = 4;
/** The command `run` or `monitors run` wraps could not be started: not found or not executable. */
export const EXIT_COMMAND_NOT_STARTED = 127;
/** The commands that take `--fail-on-failed-tests`, so the only ones that exit 3. */
export const FAILS_ON_TESTS: readonly CommandName[] = [
  'import junit',
  'import cucumber',
  'import bazel',
  'import xcresult',
];

export interface ExitCode {
  /** A number, or the words for a code that is not the CLI's own. */
  code: number | string;
  meaning: string;
  /** The commands that exit with it, when not every command does. */
  commands?: readonly CommandName[];
}

/** The Vis commands that only read or change a Vis. */
const VIS_CHANGES: readonly CommandName[] = ['vis list', 'vis get', 'vis update'];
/** The recording-link commands that read, create or change a link. */
const LINK_CHANGES: readonly CommandName[] = [
  'vis recording-links list',
  'vis recording-links get',
  'vis recording-links create',
  'vis recording-links update',
];
/** The recording-link commands that ask for a confirmation. */
const LINK_ENDS: readonly CommandName[] = [
  'vis recording-links revoke',
  'vis recording-links delete',
];

export const EXIT_CODES: readonly ExitCode[] = [
  {
    code: EXIT_OK,
    commands: ['snap wait'],
    meaning:
      'The build is complete: every screenshot is compared (with --fail-on-changes, and its changes, if any, are accepted); or disabled by PROBARA_ENABLED=false.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['snap wait'],
    meaning:
      'The build ended with an error or expired, or was still not compared when --max-wait ran out; or no build matched, or Probara refused the request or could not be reached after the retries (the log says why).',
  },
  {
    code: EXIT_USAGE,
    commands: ['snap wait'],
    meaning:
      'Usage or configuration error (unknown option, invalid value, not configured, a --build that is not a ULID, nothing that names the build). Nothing was sent.',
  },
  {
    code: EXIT_CHANGES,
    commands: ['snap wait'],
    meaning:
      'The build has changes its review did not accept (not reviewed yet, or rejected; a reference build only when rejected), and --fail-on-changes was given.',
  },
  {
    code: EXIT_OK,
    commands: ['snap upload'],
    meaning:
      'Done: the screenshots are in the build; or a dry run; or the upload failed and --ignore-upload-failures was given; or disabled by PROBARA_ENABLED=false.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['snap upload'],
    meaning:
      "An image file is not an image Probara takes (nothing was sent), or Probara refused the build or an upload (such as 409 past the plan's monthly screenshots), or could not be reached after the retries. The log says why.",
  },
  {
    code: EXIT_USAGE,
    commands: ['snap upload'],
    meaning:
      'Usage, configuration or input error (unknown option, invalid value, not configured, no directory or a directory that is missing or holds no image, a file of a type Probara does not take, a .probara.json that cannot be used, a file a run saved that is missing or out of its folder, no full commit or no branch known). Nothing was sent.',
  },
  {
    code: EXIT_OK,
    commands: ['snap skip'],
    meaning: 'Done: the skipped build passed; or disabled by PROBARA_ENABLED=false.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['snap skip'],
    meaning:
      'Probara refused the build (the log says why), or could not be reached after the retries.',
  },
  {
    code: EXIT_USAGE,
    commands: ['snap skip'],
    meaning:
      'Usage or configuration error (unknown option, invalid value, not configured, no full commit or no branch known). Nothing was sent.',
  },
  {
    code: EXIT_OK,
    commands: ['snap download'],
    meaning: 'Done: the screenshots are in the directory; or disabled by PROBARA_ENABLED=false.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['snap download'],
    meaning:
      'No build matched, or it is not compared; or Probara refused a screenshot (403 for a token without access to them) or could not be reached after the retries. The screenshots read before a failure stay in the directory.',
  },
  {
    code: EXIT_USAGE,
    commands: ['snap download'],
    meaning:
      'Usage or configuration error (unknown option, not configured, a --build that is not a ULID, nothing that names the build, a directory that is not empty). Nothing was written.',
  },
  {
    code: EXIT_OK,
    commands: ['snap finalize'],
    meaning:
      'Done (the build is finalized, or already was; or no job sent it and --skip-if-empty sent a skipped one); or disabled by PROBARA_ENABLED=false.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['snap finalize'],
    meaning:
      'Probara refused the request (the log says why: 404 when no build has this name and nonce, 409 when no machine sent its screenshots yet or the build failed or expired, 422 when the build has a shard total), or could not be reached after the retries.',
  },
  {
    code: EXIT_USAGE,
    commands: ['snap finalize'],
    meaning:
      'Usage or configuration error (unknown option, not configured, no nonce and none the CI gives, no full commit or no branch known for --skip-if-empty). Nothing was sent.',
  },
  {
    code: EXIT_OK,
    commands: ['run create', 'run close'],
    meaning:
      'Done (reported, created or closed); or disabled by PROBARA_ENABLED=false; or a dry run.',
  },
  {
    code: EXIT_OK,
    commands: FAILS_ON_TESTS,
    meaning:
      'Done (reported, created or closed); or disabled by PROBARA_ENABLED=false; or a dry run. With --fail-on-failed-tests, dry run included: no test failed, or only tests quarantined in Probara did.',
  },
  {
    code: EXIT_OK,
    commands: ['import results'],
    meaning:
      'Done (reported); or no results file matched (nothing was left unsent); or disabled by PROBARA_ENABLED=false; or a dry run.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: FAILS_ON_TESTS,
    meaning:
      'Reporting to Probara failed (a failed or partial report, invalid results, failed uploads, a failed close). Read the log before re-running: a re-run creates a new run unless --run-ulid is given, and results sent again into the same run are recorded again (each run case keeps the last outcome).',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['import results'],
    meaning:
      'Reporting to Probara failed (a failed or partial report, invalid results, failed uploads, a failed close). Read the log before re-running: results sent again into the same run are recorded again (each run case keeps the last outcome); a results file keeps what was not sent (--results-file, or the file import results sends).',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['run create', 'run close'],
    meaning:
      'Reporting to Probara failed (the create or the close failed). Read the log before re-running: a failed create may have created a run.',
  },
  {
    code: EXIT_USAGE,
    commands: ['import junit', 'run create', 'run close'],
    meaning:
      'Usage, configuration or input error (unknown option, invalid value, not configured, no file matched, invalid XML). Nothing was sent.',
  },
  {
    code: EXIT_USAGE,
    commands: ['import bazel'],
    meaning:
      'Usage, configuration or input error (unknown option, invalid value, not configured, no file matched, a file that is not a build event file). Nothing was sent.',
  },
  {
    code: EXIT_USAGE,
    commands: ['import xcresult'],
    meaning:
      'Usage, configuration or input error (unknown option, invalid value, not configured, no bundle matched, a bundle xcresulttool cannot read, a bundle anywhere but on macOS). Nothing was sent.',
  },
  {
    code: EXIT_USAGE,
    commands: ['import cucumber'],
    meaning:
      'Usage, configuration or input error (unknown option, invalid value, not configured, no file matched, a file that is not valid Cucumber JSON, a feature file that does not parse). Nothing was sent.',
  },
  {
    code: EXIT_USAGE,
    commands: ['import results'],
    meaning:
      'Usage, configuration or input error (unknown option, invalid value, not configured, a directory, a file that cannot be read or is not a results file). Nothing was sent: every file is checked first.',
  },
  {
    code: EXIT_TESTS_FAILED,
    commands: FAILS_ON_TESTS,
    meaning:
      'A test that is not quarantined failed or was blocked, or something failed outside the tests (an unhandled error, a hook, a file that could not run), or Probara could not say which tests are quarantined; and --fail-on-failed-tests was given. Codes 1 and 2 win.',
  },
  {
    code: 'the code of --test-exit-code',
    commands: FAILS_ON_TESTS,
    meaning:
      'The test command failed, and quarantined tests alone do not explain it: another test failed, no test of the reports did, the code is not the one its tool has for failed tests, or a report is missing. Code 2 wins.',
  },
  {
    code: EXIT_OK,
    commands: ['sync gherkin'],
    meaning:
      'Done: the scenarios were synced (with --dry-run, the outcome was computed and nothing was written); or disabled by PROBARA_ENABLED=false.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['sync gherkin'],
    meaning:
      'Probara refused the sync, or could not be reached after the retries. A sync that Probara refuses writes nothing: fix the cause and run it again.',
  },
  {
    code: EXIT_USAGE,
    commands: ['sync gherkin'],
    meaning:
      'Usage, configuration or input error (unknown option, invalid value, not configured, no file matched, a file that does not parse or is outside --root-dir, a step keyword that is not English, two scenarios with one automation key, more than 1,000 scenarios or 20 globs). Nothing was sent.',
  },
  {
    code: EXIT_OK,
    commands: [...VIS_CHANGES, 'vis create', 'vis delete', ...LINK_CHANGES, ...LINK_ENDS],
    meaning: 'Done; or disabled by PROBARA_ENABLED=false: nothing was sent.',
  },
  {
    code: EXIT_OK,
    commands: ['vis record'],
    meaning:
      'Done: the recording is a Vis; or disabled by PROBARA_ENABLED=false: nothing was recorded or sent.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['vis record'],
    meaning:
      'The browser could not be reached or the recording failed; or nothing was captured, or a signal came before the recording started, and no Vis was created; or Probara refused the Vis or an upload (the log says why), or could not be reached after the retries. A Vis whose upload failed was deleted again, unless the log says Probara could not be reached for that either: Probara then deletes it seven days after its creation.',
  },
  {
    code: EXIT_USAGE,
    commands: ['vis record'],
    meaning:
      'Usage or configuration error (unknown option, invalid value, not configured, no --cdp, a browser with several pages and no --target, a --target that matches no page or several). Nothing was recorded or sent.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: VIS_CHANGES,
    meaning:
      'Probara refused the request (the log says why, such as 404 for a Vis you cannot see), or could not be reached after the retries.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['vis create'],
    meaning:
      'Probara refused the Vis or an upload (the log says why), or could not be reached after the retries. The pending Vis was deleted again, unless the log says Probara could not be reached for that either: Probara then deletes it seven days after its creation.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['vis delete'],
    meaning:
      'Probara refused the deletion or could not be reached after the retries, or the deletion was not confirmed. Nothing was deleted.',
  },
  {
    code: EXIT_USAGE,
    commands: VIS_CHANGES,
    meaning:
      'Usage or configuration error (unknown option, invalid value, an id that is not a ULID or a VIS-<n> display ID, not configured). Nothing was sent.',
  },
  {
    code: EXIT_USAGE,
    commands: ['vis create'],
    meaning:
      'Usage, configuration or input error (unknown option, invalid value, not configured, a file that cannot be read or is not an MP4, WebM, PNG, JPEG or WebP file, a video whose length the file does not record and no --duration-ms, a Playwright trace that cannot be read). Nothing was sent.',
  },
  {
    code: EXIT_USAGE,
    commands: ['vis delete'],
    meaning:
      'Usage or configuration error (unknown option, an id that is not a ULID or a VIS-<n> display ID, not configured, no --yes when stdin is not a terminal). Nothing was deleted.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: LINK_CHANGES,
    meaning:
      'Probara refused the request (the log says why, such as 404 for a link you do not manage, 409 for a revoked link or past the recording links of the plan), or could not be reached after the retries.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: LINK_ENDS,
    meaning:
      'Probara refused the request or could not be reached after the retries, or it was not confirmed. The link was left as it was.',
  },
  {
    code: EXIT_USAGE,
    commands: LINK_CHANGES,
    meaning:
      'Usage or configuration error (unknown option, invalid value, an id that is not a ULID, no --title for create, an --expires in the past, nothing to change, not configured). Nothing was sent.',
  },
  {
    code: EXIT_USAGE,
    commands: LINK_ENDS,
    meaning:
      'Usage or configuration error (unknown option, an id that is not a ULID, not configured, no --yes when stdin is not a terminal). The link was left as it was.',
  },
  {
    code: EXIT_OK,
    commands: ['sourcemaps inject'],
    meaning:
      'Done: every file with a map has a debug ID (or already had one); or a dry run, which writes nothing.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['sourcemaps inject'],
    meaning:
      'A map is not a source map (not JSON, or an index map with sections): its file was left as it was, and the others were injected.',
  },
  {
    code: EXIT_USAGE,
    commands: ['sourcemaps inject'],
    meaning:
      'Usage or input error (unknown option, no directory, a directory that is not one or holds no JavaScript file with a source map). Nothing was written.',
  },
  {
    code: EXIT_OK,
    commands: ['sourcemaps upload'],
    meaning:
      'Done: every map with a debug ID was uploaded; or a dry run; or disabled by PROBARA_ENABLED=false: nothing was sent.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['sourcemaps upload'],
    meaning:
      'Probara refused a map (the log says why) or could not be reached after the retries, or a map is not a source map. The other maps were uploaded: running the command again uploads every map again.',
  },
  {
    code: EXIT_USAGE,
    commands: ['sourcemaps upload'],
    meaning:
      'Usage or configuration error (unknown option, no --release, not configured, no directory, a directory that holds no source map with a debug ID). Nothing was sent.',
  },
  {
    code: EXIT_OK,
    commands: ['releases set-commits'],
    meaning:
      'Done: Probara recorded the commits of the release; or no commit follows --previous-commit; or a dry run; or disabled by PROBARA_ENABLED=false: nothing was sent.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['releases set-commits'],
    meaning:
      'Probara refused the commits (the log says why, such as 422 for a repository that is not linked to the project or a commit GitHub does not have, 409 for a GitHub connection to reconnect), or could not be reached after the retries.',
  },
  {
    code: EXIT_USAGE,
    commands: ['releases set-commits'],
    meaning:
      'Usage or configuration error (unknown option, no --release, not exactly one of --auto, --commit and --local, a --commit that does not parse, not a git repository, an origin remote that is not on GitHub, not configured). Nothing was sent.',
  },
  {
    code: EXIT_OK,
    commands: ['releases new', 'releases finalize', 'releases archive', 'releases restore'],
    meaning:
      'Done: Probara created or changed the release, or the release already existed for releases new; or a dry run; or disabled by PROBARA_ENABLED=false: nothing was sent.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['releases new', 'releases finalize', 'releases archive', 'releases restore'],
    meaning:
      'Probara refused the request (the log says why, such as 404 for an unknown release or 422 for an invalid version), or could not be reached after the retries.',
  },
  {
    code: EXIT_USAGE,
    commands: ['releases new', 'releases finalize', 'releases archive', 'releases restore'],
    meaning:
      'Usage or configuration error (unknown option, no version, a --released that is not a time, not configured). Nothing was sent.',
  },
  {
    code: EXIT_OK,
    commands: ['releases deploys new'],
    meaning:
      'Done: Probara recorded the deploy; or a dry run; or disabled by PROBARA_ENABLED=false: nothing was sent.',
  },
  {
    code: EXIT_REPORTING_FAILED,
    commands: ['releases deploys new'],
    meaning:
      'Probara refused the deploy (the log says why, such as 404 for an unknown project or 422 for an invalid value), or could not be reached after the retries.',
  },
  {
    code: EXIT_USAGE,
    commands: ['releases deploys new'],
    meaning:
      'Usage or configuration error (unknown option, no version, no --environment, a --started or --finished that is not a time, --started after --finished, not configured). Nothing was sent.',
  },
  {
    code: EXIT_OK,
    commands: ['releases gate'],
    meaning:
      'The release passes its gate: no criterion failed (a criterion without enough data or without a threshold never fails); or disabled by PROBARA_ENABLED=false: nothing was evaluated.',
  },
  {
    code: EXIT_GATE_FAILED,
    commands: ['releases gate'],
    meaning:
      'The release fails its gate: at least one criterion failed; the output says which and why.',
  },
  {
    code: EXIT_USAGE,
    commands: ['releases gate'],
    meaning:
      'Usage, configuration or network error (unknown option, no version, an unknown --period, not configured), or Probara refused the evaluation (such as 404 for an unknown release) or could not be reached after the retries. No gate was evaluated.',
  },
  {
    code: EXIT_OK,
    commands: ['run'],
    meaning:
      'The command exited 0, or failed only because of tests quarantined in Probara, which recorded them.',
  },
  {
    code: 'the exit code of the command',
    commands: ['run'],
    meaning:
      'Anything else: a test that is not quarantined failed, something failed outside the tests, a report is missing, old, empty or cut, or Probara could not be reached or is not configured (the log says why). A command ended by a signal exits 128 plus its number.',
  },
  {
    code: EXIT_USAGE,
    commands: ['run'],
    meaning:
      'Usage error (no command after --, an unknown option, an invalid value): the command was not run. A command that exits 2 exits 2 too.',
  },
  {
    code: EXIT_COMMAND_NOT_STARTED,
    commands: ['run'],
    meaning: 'The command could not be started (not found or not executable).',
  },
  {
    code: EXIT_OK,
    commands: ['validate junit', 'validate bazel'],
    meaning: 'Every file can be imported; the warnings say what would make its results better.',
  },
  {
    code: EXIT_USAGE,
    commands: ['validate junit', 'validate bazel'],
    meaning:
      'A file is not a report of the format, or cannot be read; or a usage error (unknown option, no file matched).',
  },
  {
    code: EXIT_OK,
    commands: ['monitors run'],
    meaning:
      'The command exited 0; or disabled by PROBARA_ENABLED=false and the command exited 0. Check-ins that could not be sent never change the exit code.',
  },
  {
    code: EXIT_USAGE,
    commands: ['monitors run'],
    meaning:
      'Usage or configuration error (no slug, no command after --, no or an invalid DSN, a monitor option without --schedule or --interval, an invalid --interval): the command was not run. A command that exits 2 exits 2 too.',
  },
  {
    code: EXIT_COMMAND_NOT_STARTED,
    commands: ['monitors run'],
    meaning: 'The command could not be started (not found or not executable).',
  },
];
