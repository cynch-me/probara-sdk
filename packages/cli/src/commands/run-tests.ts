/**
 * `probara run [options] -- <command...>`: runs a test command and exits with its exit code, or with
 * 0 when that code is explained by quarantined tests alone. The reports the command writes say which
 * tests failed; a reporter that cannot change the exit code of its tool (Cypress) says it itself.
 */
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readRunVerdicts,
  RUN_COMMAND_VARIABLE,
  RUN_DRY_RUN_VARIABLE,
  RUN_VERDICT_VARIABLE,
  type ProbaraOptions,
  type QuarantineSummary,
  type ReportSummary,
  type RunOutcome,
  type RunVerdict,
} from '@probara/core';
import { BAZEL_TESTS_FAILED } from '../bazel/reports.js';
import { resolveSetup } from '../configuration.js';
import { EXIT_COMMAND_NOT_STARTED, EXIT_OK } from '../exit-codes.js';
import { displayPath } from '../files.js';
import { UsageError, type ParsedCommandLine } from '../options.js';
import {
  gatherReports,
  matchReports,
  readReports,
  REPORT_FORMATS,
  type ReportFormat,
  type TestReport,
} from '../reports.js';
import { runChild, type Ended } from './child.js';
import type { CommandContext } from './context.js';
import {
  filesOf,
  logReports,
  preview,
  readingOptionsOf,
  reportOptionsOf,
  sendReports,
} from './import-reports.js';
import {
  countTests,
  isDryRun,
  printDryRun,
  reportingFailures,
  writeSummary,
  type Tests,
} from './reporting.js';

const HELP = 'probara run';
const EXAMPLE = 'probara run --junit "reports/*.xml" -- npm test';
/** From here on, shells say a command could not run or was ended by a signal. */
const FIRST_RESERVED_CODE = 126;

/**
 * The exit codes a tool ends with when tests failed: another one says something else went wrong. A
 * tool that is not here may use any.
 */
const FAILED_TESTS_CODES: Readonly<Record<string, readonly number[]>> = {
  jest: [1],
  vitest: [1],
  playwright: [1],
  pytest: [1],
  gotestsum: [1],
  surefire: [1],
  bazel: [BAZEL_TESTS_FAILED],
  xcresult: [65],
};

type Patterns = readonly (readonly [ReportFormat, readonly string[]])[];
/** What each report file was before the command: its time and size. */
type Snapshot = ReadonlyMap<string, string>;

function patternsOf(values: ParsedCommandLine['values']): Patterns {
  return REPORT_FORMATS.flatMap((format) => {
    const patterns = values.get(format);
    return Array.isArray(patterns) && patterns.length > 0 ? [[format, patterns] as const] : [];
  });
}

async function stampOf(path: string): Promise<string> {
  try {
    const { mtimeMs, ctimeMs, size, ino } = await stat(path);
    return [mtimeMs, ctimeMs, size, ino].join(' ');
  } catch {
    return '';
  }
}

async function snapshotOf(patterns: Patterns, cwd: string): Promise<Snapshot> {
  const snapshot = new Map<string, string>();
  for (const [format, paths] of patterns) {
    const { files } = await matchReports(format, paths, cwd);
    for (const file of files) snapshot.set(file, await stampOf(file));
  }
  return snapshot;
}

/** The files the command wrote, by format, and why the others say nothing about it. */
async function writtenSince(
  before: Snapshot,
  patterns: Patterns,
  cwd: string,
): Promise<{ written: [ReportFormat, string[]][]; problems: string[] }> {
  const written: [ReportFormat, string[]][] = [];
  const problems: string[] = [];
  for (const [format, paths] of patterns) {
    const { files, unmatched, directories } = await matchReports(format, paths, cwd);
    const fresh: string[] = [];
    for (const file of files) {
      if (before.get(file) === (await stampOf(file))) {
        problems.push(
          `${displayPath(file, cwd)} was there before the command, which did not write it again`,
        );
      } else fresh.push(file);
    }
    problems.push(
      ...unmatched.map((pattern) => `the command wrote no report at ${pattern}`),
      ...directories.map((directory) => `${directory} is a directory, not a report`),
    );
    written.push([format, fresh]);
  }
  return { written, problems };
}

/** Why the exit code cannot come from failed tests alone; `undefined` when it can. */
function unexpectedCode(
  code: number,
  signal: string | undefined,
  reports: readonly TestReport[],
  given: number | undefined,
): string | undefined {
  if (signal !== undefined) return `the command was ended by ${signal}`;
  if (code >= FIRST_RESERVED_CODE || code < 0) {
    return `the exit code ${code} says the command crashed or was stopped`;
  }
  if (given !== undefined) {
    return code === given
      ? undefined
      : `the command exits ${given} when tests fail, not ${code} (--failed-tests-exit-code)`;
  }
  for (const { format, dialect } of reports) {
    const tool = dialect ?? format;
    const codes = FAILED_TESTS_CODES[tool];
    if (codes !== undefined && !codes.includes(code)) {
      return `${tool} exits ${codes.join(' or ')} when tests fail, not ${code} (--failed-tests-exit-code changes it)`;
    }
  }
  return undefined;
}

/** The verdicts that speak against excusing the run, one line each. */
function objectionsOf(verdicts: readonly RunVerdict[]): string[] {
  return verdicts
    .filter(({ status }) => status !== 'excused')
    .map(({ client }) => `${client} does not excuse its run`);
}

interface Finished {
  exitCode: number;
  files: ReturnType<typeof filesOf>;
  tests: Tests;
  summary?: ReportSummary;
}

const NOTHING: Pick<Finished, 'files' | 'tests'> = { files: [], tests: countTests([]) };

/** The exit code of a run without reports: what its reporters decided. */
function judgeVerdicts(
  { code, signal }: Extract<Ended, { kind: 'exited' }>,
  verdicts: readonly RunVerdict[],
  logger: CommandContext['logger'],
): number {
  const stays = (reason: string) => {
    logger.warn(`The exit code stays ${code}: ${reason}`);
    return code;
  };
  if (verdicts.length === 0) {
    return stays(
      'nothing told probara which tests failed. Name the reports the command writes, such as --junit "reports/*.xml"',
    );
  }
  const [objection] = objectionsOf(verdicts);
  if (objection !== undefined) return stays(objection);
  const crash = unexpectedCode(code, signal, [], undefined);
  if (signal !== undefined) return stays(crash ?? signal);
  if (!verdicts.some(({ exitCodes }) => exitCodes.includes(code))) {
    const expected = [...new Set(verdicts.flatMap(({ exitCodes }) => exitCodes))].join(' or ');
    return stays(`its quarantined tests explain the exit code ${expected}, not ${code}`);
  }
  logger.info(`Exit code 0 instead of ${code}: only quarantined tests failed`);
  return EXIT_OK;
}

/** Sends the reports the command wrote, and decides its exit code. */
async function judgeReports(
  { code, signal }: Extract<Ended, { kind: 'exited' }>,
  verdicts: readonly RunVerdict[],
  { patterns, before }: { patterns: Patterns; before: Snapshot },
  { values, options }: { values: ParsedCommandLine['values']; options: ProbaraOptions },
  context: CommandContext,
): Promise<Finished> {
  const { io, logger } = context;
  const dryRun = isDryRun(values, io);
  const setup = resolveSetup(options, io.env, {
    requireCredentials: !dryRun,
    forkReports: true,
    now: io.now,
  });
  logger.debugEnabled = setup.kind === 'ready' ? setup.config.debug : values.get('debug') === true;
  const { written, problems } = await writtenSince(before, patterns, io.cwd);
  const reports: TestReport[] = [];
  for (const [format, files] of written) {
    const reading = await readReports(
      format,
      files,
      readingOptionsOf(values, options, setup, context),
    );
    reports.push(...reading.reports);
    problems.push(...reading.errors);
  }
  problems.push(
    ...reports
      .filter(({ results }) => results.length === 0)
      .map(({ path }) => `${path} holds no test`),
  );
  const gathered = gatherReports(reports);
  const { failures, otherFailures, finals, results } = gathered;
  const tests = countTests(finals);
  const files = filesOf(reports);
  if (reports.length > 0) logReports(reports, gathered, tests, logger);

  /** Why the reports do not explain the exit code. */
  const reasons: string[] = [];
  let outcome: RunOutcome = { failures: [], originalExitCode: code };
  if (code !== EXIT_OK) {
    const given = values.get('failed-tests-exit-code');
    const unexpected = unexpectedCode(
      code,
      signal,
      reports,
      typeof given === 'number' ? given : undefined,
    );
    if (unexpected !== undefined) reasons.push(unexpected);
    reasons.push(...problems, ...objectionsOf(verdicts));
    if (reports.length > 0 && failures.length + otherFailures.length === 0) {
      reasons.push('no test of the reports failed');
    }
    outcome = { failures, otherFailures: [...reasons, ...otherFailures], originalExitCode: code };
  } else {
    for (const problem of problems) logger.warn(problem);
  }

  const logReasons = (decision: QuarantineSummary | undefined) => {
    // With a quarantined failure, the decision was logged with every reason against it.
    if (reasons.length === 0 || (decision?.quarantined.length ?? 0) > 0) return;
    for (const reason of reasons) logger.warn(reason);
    logger.warn(`The exit code stays ${code}`);
  };

  if (setup.kind === 'invalid') {
    for (const warning of setup.warnings) logger.warn(warning);
    for (const problem of setup.problems) logger.warn(problem);
    logger.warn(`Nothing was sent, and the exit code stays ${code}`);
    return { exitCode: code, files, tests };
  }
  if (dryRun) {
    for (const warning of setup.warnings) logger.warn(warning);
    const quarantine = code === EXIT_OK ? undefined : await preview(setup, outcome, context);
    logReasons(quarantine);
    const exitCode = quarantine?.status === 'excused' ? EXIT_OK : code;
    if (setup.kind === 'ready') {
      const document = { command: { exitCode: code }, files };
      const { projectCode, config } = setup;
      const routed = projectCode !== undefined;
      const fileCount = files.length;
      const imported = {
        document,
        fileCount,
        tests,
        quarantine,
        values,
        routed,
        exitCodeOf: () => exitCode,
      };
      await printDryRun(config, results, imported, context);
    }
    return { exitCode, files, tests };
  }

  const summary = await sendReports(reports, gathered, outcome, { options, setup }, context);
  const decision = summary.quarantine;
  logReasons(decision);
  const failed = reportingFailures(summary);
  // Why a fork could not report was already logged.
  const isFork = setup.kind === 'ready' && setup.config.fork !== undefined;
  if (failed.length > 0 && !isFork)
    logger.warn(`Reporting to Probara failed (${failed.join(', ')})`);
  const excused = code !== EXIT_OK && decision?.status === 'excused';
  return { exitCode: excused ? EXIT_OK : code, files, tests, summary };
}

export async function runTestsCommand(
  { values, positionals }: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
  args: readonly string[],
): Promise<number> {
  const { io, logger } = context;
  const terminator = args.indexOf('--');
  const command = terminator === -1 ? [] : args.slice(terminator + 1);
  const [extra] = positionals.slice(0, positionals.length - command.length);
  if (extra !== undefined || command.length === 0) {
    const what =
      extra === undefined
        ? 'Give the command to run'
        : `Unexpected argument "${extra}": give the command`;
    throw new UsageError(`${what} after --, such as ${EXAMPLE}`, HELP);
  }
  const options = reportOptionsOf('run', values, context, clientName);
  const patterns = patternsOf(values);
  const before = await snapshotOf(patterns, io.cwd);
  const dryRun = isDryRun(values, io);
  const folder = await mkdtemp(join(tmpdir(), 'probara-run-'));
  try {
    const verdictFile = join(folder, 'verdicts.jsonl');
    const ended = await runChild(
      command,
      {
        [RUN_VERDICT_VARIABLE]: verdictFile,
        [RUN_COMMAND_VARIABLE]: command.join(' '),
        ...(dryRun ? { [RUN_DRY_RUN_VARIABLE]: '1' } : {}),
      },
      io,
    );
    if (ended.kind === 'not-started') {
      logger.error(`Could not start ${command[0] ?? ''}: ${ended.reason}`);
      return EXIT_COMMAND_NOT_STARTED;
    }
    const verdicts = readRunVerdicts(verdictFile) ?? [];
    let finished: Finished = { exitCode: ended.code, ...NOTHING };
    try {
      if (patterns.length > 0) {
        finished = await judgeReports(
          ended,
          verdicts,
          { patterns, before },
          { values, options },
          context,
        );
      } else if (ended.code !== EXIT_OK) {
        finished = { exitCode: judgeVerdicts(ended, verdicts, logger), ...NOTHING };
      }
    } catch (error) {
      logger.warn(
        `The exit code stays ${ended.code}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const { exitCode, files, tests, summary } = finished;
    if (!dryRun || patterns.length === 0) {
      const document = {
        ...(summary === undefined ? {} : { status: summary.status }),
        command: {
          exitCode: ended.code,
          ...(ended.signal === undefined ? {} : { signal: ended.signal }),
        },
        exitCode,
        files,
        tests,
        ...(verdicts.length === 0 ? {} : { verdicts }),
        ...(summary === undefined ? {} : { summary }),
      };
      await writeSummary(document, values, context);
    }
    return exitCode;
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
}
