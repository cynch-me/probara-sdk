/**
 * `probara import junit|cucumber|bazel|xcresult <paths...>`: the test reports of one format into one
 * Probara run, through core.
 */
import {
  createReporter,
  previewQuarantine,
  type ProbaraOptions,
  type QuarantineSummary,
  type RunOutcome,
} from '@probara/core';
import { resolveSetup, type Setup } from '../configuration.js';
import { EXIT_OK, EXIT_REPORTING_FAILED, EXIT_TESTS_FAILED, EXIT_USAGE } from '../exit-codes.js';
import type { JUnitDialect } from '../junit/dialects.js';
import {
  stringOf,
  toCoreOptions,
  UsageError,
  type CommandName,
  type OptionValue,
  type ParsedCommandLine,
} from '../options.js';
import {
  gatherReports,
  matchReports,
  readReports,
  type GatheredReports,
  type ReportFormat,
  type ReportReadingOptions,
  type TestReport,
} from '../reports.js';
import { xcresultTool } from '../xcresult/tool.js';
import type { CommandContext } from './context.js';
import {
  countTests,
  describeTests,
  endDryRun,
  isDryRun,
  logRunLeftOpen,
  logTarget,
  plural,
  printDryRun,
  reportingFailures,
  resultsFileOption,
  runtimeOf,
  warnIgnoredSource,
  writeSummary,
  type Tests,
} from './reporting.js';

type Values = ReadonlyMap<string, OptionValue>;

/** File lines of the pre-flight block at info; the rest are logged at debug. */
const MAX_LISTED_FILES = 10;

/** What the messages of an import call its files and tests. */
const WORDS: Readonly<Record<ReportFormat, { files: string; file: string; test: string }>> = {
  junit: { files: 'JUnit files', file: 'JUnit file', test: 'testcase' },
  cucumber: { files: 'Cucumber JSON files', file: 'Cucumber JSON file', test: 'scenario' },
  bazel: { files: 'build event files', file: 'build event file', test: 'test' },
  xcresult: { files: 'result bundles', file: 'result bundle', test: 'test' },
};
/** The formats whose reports reference files to upload. */
const WITH_ATTACHMENTS: ReadonlySet<ReportFormat> = new Set(['junit', 'bazel']);

/** The files of the reports, as the summary lists them. */
export function filesOf(reports: readonly TestReport[]) {
  return reports.map(({ path, dialect, results }) => ({
    path,
    ...(dialect === undefined ? {} : { dialect }),
    results: results.length,
  }));
}

/**
 * The projects whose ids are read from test names: the project, then those of `--projects`; none
 * without a project. With reporting off, those it would report to.
 */
function projectCodesOf(setup: Setup): string[] {
  // Reporting off: a results file keeps the case links of the project it would report to.
  if (setup.kind === 'disabled') return setup.projectCodes;
  if (setup.kind !== 'ready' || setup.projectCode === undefined) return [];
  return [setup.projectCode, ...setup.config.projects.map((project) => project.projectId)];
}

/** How the files of a command are read, from its flags. */
export function readingOptionsOf(
  values: Values,
  options: ProbaraOptions,
  setup: Setup,
  { io }: Pick<CommandContext, 'io'>,
): ReportReadingOptions {
  const dialect = stringOf(values, 'dialect');
  return {
    cwd: io.cwd,
    rootDir: options.rootDir ?? io.cwd,
    dialect: dialect === undefined || dialect === 'auto' ? undefined : (dialect as JUnitDialect),
    projectCodes: projectCodesOf(setup),
    errorStatus: stringOf(values, 'error-status') as 'failed' | 'blocked' | undefined,
    attachOutput: values.get('attach-output') === true,
    xcresult: io.xcresult ?? xcresultTool,
  };
}

/** The core options of a command that sends reports. */
export function reportOptionsOf(
  command: CommandName,
  values: Values,
  { io, logger }: Pick<CommandContext, 'io' | 'logger'>,
  clientName: string,
): ProbaraOptions {
  warnIgnoredSource(values, logger);
  return {
    rootDir: io.cwd,
    ...toCoreOptions(command, values, io.cwd),
    ...resultsFileOption(values, io),
    clientName,
    // A dry run shows what would be sent, whether or not reporting is turned on.
    ...(isDryRun(values, io) ? { enabled: true } : {}),
  };
}

/** The test tool of the reports, as Probara shows it. */
function frameworkOf(reports: readonly TestReport[]): string | undefined {
  const names = new Set(
    reports.map(({ format, dialect }) =>
      dialect === undefined ? format : dialect === 'generic' ? 'junit' : dialect,
    ),
  );
  return names.size === 1 ? [...names][0] : names.size === 0 ? undefined : 'junit';
}

/** Logs what the reports hold: their warnings, a line per file and the totals. */
export function logReports(
  reports: readonly TestReport[],
  { results, finals }: GatheredReports,
  tests: Tests,
  logger: CommandContext['logger'],
): void {
  for (const { notes, warnings } of reports) {
    for (const note of notes) logger.info(note);
    for (const warning of warnings) logger.warn(warning);
  }
  reports.forEach(({ path, dialect, results: { length } }, index) => {
    const line = `${path}: ${dialect === undefined ? '' : `${dialect}, `}${plural(length, 'result')}`;
    if (index < MAX_LISTED_FILES) logger.info(line);
    else logger.debug(line);
  });
  if (reports.length > MAX_LISTED_FILES) {
    logger.info(
      `...and ${plural(reports.length - MAX_LISTED_FILES, 'more file')} (--debug lists them)`,
    );
  }
  const earlier = results.length - finals.length;
  logger.info(
    `Results: ${finals.length} ${describeTests(tests)}${earlier === 0 ? '' : ` and ${plural(earlier, 'earlier attempt')}`}`,
  );
}

/** What quarantine decides, when Probara can be asked: nothing is sent. */
export async function preview(
  setup: Setup,
  outcome: RunOutcome,
  { io, logger }: Pick<CommandContext, 'io' | 'logger'>,
): Promise<QuarantineSummary | undefined> {
  const token = io.env.PROBARA_API_TOKEN?.trim() ?? '';
  const credentials = token !== '' || (setup.kind === 'ready' && setup.config.fork !== undefined);
  if (setup.kind !== 'ready' || setup.projectCode === undefined || !credentials) {
    logger.warn('Quarantine was not read: it needs PROBARA_API_TOKEN and a project');
    return undefined;
  }
  return previewQuarantine(setup.config, outcome, runtimeOf(io, logger));
}

/** Sends the reports and what the run ended with; `setup` is what `options` resolve to. */
export async function sendReports(
  reports: readonly TestReport[],
  { results }: GatheredReports,
  outcome: RunOutcome | undefined,
  { options, setup }: { options: ProbaraOptions; setup: Setup },
  { io, logger }: Pick<CommandContext, 'io' | 'logger'>,
) {
  if (setup.kind === 'disabled') {
    logger.info(`${setup.reason}: nothing was sent`);
  } else if (setup.kind === 'ready' && results.length > 0) {
    logTarget(setup.config, setup.projectCode, logger, {
      attachments: reports.some(({ format }) => WITH_ATTACHMENTS.has(format)),
    });
  }
  const framework = frameworkOf(reports);
  const reporter = createReporter({
    ...options,
    ...runtimeOf(io, logger),
    ...(framework === undefined ? {} : { upload: { framework } }),
  });
  for (const result of results) reporter.addResult(result);
  return reporter.complete(outcome);
}

/** The handler of the import of one format. */
export function importReports(format: ReportFormat) {
  const command = `import ${format}` as const;
  const helpCommand = `probara ${command}`;
  const words = WORDS[format];

  return async (
    { values, positionals }: ParsedCommandLine,
    context: CommandContext,
    clientName: string,
  ): Promise<number> => {
    const { io, logger } = context;
    if (positionals.length === 0) {
      throw new UsageError(
        `Missing the ${words.files} (or globs, or directories) to import`,
        helpCommand,
      );
    }
    const dryRun = isDryRun(values, io);
    const gate = values.get('fail-on-failed-tests') === true;
    const options = reportOptionsOf(command, values, context, clientName);

    const setup = resolveSetup(options, io.env, {
      requireCredentials: !dryRun,
      forkReports: true,
      now: io.now,
    });
    logger.debugEnabled =
      setup.kind === 'ready' ? setup.config.debug : values.get('debug') === true;
    // Core's reporter resolves the same options and logs these warnings itself, but only when it
    // runs with reporting on (disabled, it logs them at debug): log them here on every other path (a
    // dry run, reporting off, an invalid setup, or an input error found first).
    const reporterWarns = !dryRun && setup.kind === 'ready';
    const logSetupWarnings = () => {
      for (const warning of setup.warnings) logger.warn(warning);
    };
    if (!reporterWarns) logSetupWarnings();
    if (setup.kind === 'invalid') {
      for (const problem of setup.problems) logger.error(problem);
      logger.error('Nothing was sent.');
      return EXIT_USAGE;
    }

    const matched = await matchReports(format, positionals, io.cwd);
    if (matched.files.length === 0) {
      if (reporterWarns) logSetupWarnings();
      const directories = matched.directories.length === 0 ? '' : ' (a directory is not one)';
      const message = `No ${words.file} matched ${positionals.join(', ')}${directories}`;
      if (values.get('allow-empty') !== true) throw new UsageError(message, helpCommand);
      logger.info(`${message}: nothing to send (--allow-empty)`);
      const files: unknown[] = [];
      await writeSummary(
        { status: 'empty', exitCode: EXIT_OK, files, tests: countTests([]) },
        values,
        context,
      );
      return EXIT_OK;
    }
    // Only when some file matched: otherwise the error above names every pattern, and a warning per
    // pattern would only repeat it.
    for (const pattern of matched.unmatched) logger.warn(`No file matched ${pattern}`);
    for (const directory of matched.directories) logger.warn(`Ignored ${directory}: a directory`);
    const { reports, errors } = await readReports(
      format,
      matched.files,
      readingOptionsOf(values, options, setup, context),
    );
    for (const error of errors) logger.error(error);
    if (errors.length > 0) {
      if (reporterWarns) logSetupWarnings();
      logger.error(
        format === 'cucumber'
          ? `Nothing was sent: ${plural(errors.length, 'problem')} to fix first.`
          : `Nothing was sent: ${plural(errors.length, 'file')} could not be imported. ${errors.length === 1 ? 'Fix it or leave it out.' : 'Fix them or leave them out.'}`,
      );
      return EXIT_USAGE;
    }

    const gathered = gatherReports(reports);
    const { results, finals, failures, otherFailures, unseenFailures, leftOut } = gathered;
    const tests = countTests(finals);
    const files = filesOf(reports);
    logReports(reports, gathered, tests, logger);
    if (results.length === 0) {
      logger.warn(
        `No ${words.test} found in ${plural(reports.length, 'file')}: there is nothing to send`,
      );
    }
    const outcome: RunOutcome | undefined =
      gate && failures.length + otherFailures.length > 0
        ? { failures, otherFailures, originalExitCode: EXIT_TESTS_FAILED }
        : undefined;
    /** Whether the tests fail the command, and why: quarantine did not excuse them. */
    const failed = (quarantine: QuarantineSummary | undefined): boolean => {
      if (outcome === undefined || quarantine?.status === 'excused') return false;
      const count = tests.failed + tests.blocked;
      // An error that is no test fails the gate like a failed result: dropping it never passes.
      const reasons = [
        ...(count > 0 ? [`${plural(count, 'result')} failed or blocked`] : []),
        ...(leftOut > 0 ? [`${plural(leftOut, 'unhandled error')} left out`] : []),
        ...(unseenFailures > 0 ? [`${plural(unseenFailures, 'failure')} outside the tests`] : []),
      ];
      logger.error(`Exit 3: ${reasons.join(' and ')} (--fail-on-failed-tests)`);
      return true;
    };

    if (dryRun) {
      // A dry run resolves with reporting forced on, so it is never disabled.
      if (setup.kind !== 'ready') return EXIT_OK;
      logTarget(setup.config, setup.projectCode, logger, {
        attachments: WITH_ATTACHMENTS.has(format),
      });
      const quarantine = outcome === undefined ? undefined : await preview(setup, outcome, context);
      return printDryRun(
        setup.config,
        results,
        {
          document: { files },
          fileCount: files.length,
          tests,
          quarantine,
          values,
          exitCodeOf: (invalid) =>
            endDryRun(invalid, logger) || (failed(quarantine) ? EXIT_TESTS_FAILED : EXIT_OK),
          routed: setup.projectCode !== undefined,
        },
        context,
      );
    }

    const summary = await sendReports(reports, gathered, outcome, { options, setup }, context);
    const problems = reportingFailures(summary);
    let exitCode = EXIT_OK;
    // The author of a fork can do nothing about it: the log says why, and the tests decide.
    const isFork = setup.kind === 'ready' && setup.config.fork !== undefined;
    if (problems.length > 0 && !isFork) {
      exitCode = EXIT_REPORTING_FAILED;
      logger.error(`Exit 1: reporting to Probara failed (${problems.join(', ')})`);
      logRunLeftOpen(summary, setup.kind === 'ready' && 'ulid' in setup.config.run, logger);
    } else if (failed(summary.quarantine)) {
      exitCode = EXIT_TESTS_FAILED;
    }
    await writeSummary(
      { status: summary.status, exitCode, files, tests, summary },
      values,
      context,
    );
    return exitCode;
  };
}
