/** What both imports share: counting, the pre-flight target, the dry run and the exit reasons. */
import {
  applyStatusRules,
  isResultStatus,
  isWrappedDryRun,
  parseCaseDisplayId,
  projectOfCase,
  toReportEntry,
  type FailedTest,
  type ReportResultEntry,
  type ReportSummary,
  type ResolvedConfig,
  type QuarantineSummary,
  type ResultStatus,
  type TestResultInput,
} from '@probara/core';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { EXIT_OK, EXIT_REPORTING_FAILED } from '../exit-codes.js';
import type { CliIO } from '../io.js';
import { stringOf, type OptionValue } from '../options.js';
import type { CommandContext } from './context.js';

/** The tests of each status; `invalid` only when a results file has some. */
export type Tests = Record<Exclude<ResultStatus, 'invalid'>, number> & { invalid?: number };

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The results of each status; a result of an unknown status (a hand-edited file) counts in none. */
export function countTests(results: readonly TestResultInput[]): Tests {
  const tests: Tests = { passed: 0, failed: 0, skipped: 0, blocked: 0 };
  for (const result of results) {
    const status: unknown = (result as Partial<TestResultInput> | null)?.status;
    if (isResultStatus(status)) tests[status] = (tests[status] ?? 0) + 1;
  }
  return tests;
}

/** `(7 passed, 2 failed, 1 skipped, 0 blocked)` */
export function describeTests(tests: Tests): string {
  const invalid = tests.invalid === undefined ? '' : `, ${tests.invalid} invalid`;
  return `(${tests.passed} passed, ${tests.failed} failed, ${tests.skipped} skipped, ${tests.blocked} blocked${invalid})`;
}

/** Exit 1 reasons: what failed at runtime, from core's summary. */
export function reportingFailures(summary: ReportSummary): string[] {
  const reasons: string[] = [];
  if (summary.status === 'failed' || summary.status === 'partial') {
    reasons.push(`the report ${summary.status === 'failed' ? 'failed' : 'was partial'}`);
  } else if (summary.errors.length > 0) {
    reasons.push(plural(summary.errors.length, 'error'));
  }
  if (summary.invalid > 0) reasons.push(plural(summary.invalid, 'invalid result'));
  if (summary.attachments.failed > 0) {
    reasons.push(`${plural(summary.attachments.failed, 'attachment')} failed to upload`);
  }
  return reasons;
}

/**
 * After exit 1: the run that stays open, and how to send into it instead of creating a new one.
 * A reused run was already given, so a re-run sends into it anyway, every result again.
 */
export function logRunLeftOpen(
  summary: ReportSummary,
  reused: boolean,
  logger: CommandContext['logger'],
): void {
  const { run } = summary;
  if (run?.state !== 'open') return;
  const next = reused
    ? 'running the same command again sends every result into it again'
    : `--run-ulid ${run.ulid} imports into it instead of a new run`;
  logger.info(`The run ${run.displayId} (${run.url}) is still open: ${next}`);
}

export function describeRun(run: ResolvedConfig['run']): string {
  return 'ulid' in run ? `${run.ulid} (existing run)` : `new run "${run.name}"`;
}

/**
 * Where the results go: never the token. `attachments: false` leaves out the attachment setting,
 * for a report that carries no attachments (Cucumber JSON).
 */
export function logTarget(
  config: ResolvedConfig,
  projectCode: string | undefined,
  logger: CommandContext['logger'],
  { attachments = true }: { attachments?: boolean } = {},
): void {
  logger.info(`Project: ${projectCode ?? '(none: ids in test names are not linked)'}`);
  if (config.projects.length > 0) {
    logger.info(
      `Other projects: ${config.projects.map((project) => project.projectId).join(', ')}`,
    );
  }
  logger.info(`Run: ${describeRun(config.run)}`);
  for (const project of config.projects) {
    logger.info(`Run of ${project.projectId}: ${describeRun(project.run)}`);
  }
  logger.info(`Base URL: ${config.baseUrl}`);
  logger.info(`Missing cases: ${config.createMissingCases ? 'created' : 'not created'}`);
  if (attachments) logger.info(`Attachments: ${config.uploadAttachments ? 'on' : 'off'}`);
}

/** What a dry run of some results shows: a line per result, and the entries Probara would get. */
export interface DryRun {
  lines: string[];
  entries: ReportResultEntry[];
  /** Entries `--status-filter` leaves out: shown, never sent. */
  filtered: ReportResultEntry[];
  /** Entries linked to a case of a project that is not listed: shown, never sent. */
  dropped: ReportResultEntry[];
  /** Results core could not convert: a real import counts them as invalid and exits 1. */
  invalid: number;
}

/**
 * The dry run of `results` under `config`. `routed`: the project is known, so entries of unlisted
 * projects can be told apart.
 */
export function dryRunOf(
  config: ResolvedConfig,
  results: readonly TestResultInput[],
  routed: boolean,
  logger: CommandContext['logger'],
): DryRun {
  const run: DryRun = { lines: [], entries: [], filtered: [], dropped: [], invalid: 0 };
  for (const result of results) {
    try {
      const rules = applyStatusRules(result.status, config, result);
      const conversion = toReportEntry(result, {
        rootDir: config.rootDir,
        sentAs: { status: rules.status },
      });
      const { entry } = conversion;
      const line = `${entry.status}\t${entry.caseDisplayId ?? '-'}\t${entry.automationKey ?? ''}`;
      if (rules.filtered) {
        run.filtered.push(entry);
        run.lines.push(`${line}\tfiltered: not sent`);
        continue;
      }
      if (routed && projectOfCase(entry.caseDisplayId, config) === undefined) {
        const other = parseCaseDisplayId(entry.caseDisplayId ?? '')?.projectCode ?? '?';
        run.dropped.push(entry);
        run.lines.push(`${line}\tdropped: ${other} is not listed in --projects, not sent`);
        continue;
      }
      for (const warning of conversion.warnings) logger.warn(warning);
      run.entries.push(entry);
      run.lines.push(line);
    } catch (error) {
      // A real import counts it as invalid and exits 1: so does the dry run.
      run.invalid += 1;
      logger.warn(
        `Skipped an invalid result: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return run;
}

/** The last line of a text dry run: the results of every file, and those that are not sent. */
export function dryRunTotal(runs: readonly DryRun[], fileCount: number, tests: Tests): string {
  const count = (pick: (run: DryRun) => readonly unknown[]) =>
    runs.reduce((sum, run) => sum + pick(run).length, 0);
  const filtered = count((run) => run.filtered);
  const dropped = count((run) => run.dropped);
  const left = [
    ...(filtered === 0 ? [] : [`; ${filtered} filtered out, not sent`]),
    ...(dropped === 0 ? [] : [`; ${dropped} dropped (a project not listed), not sent`]),
  ].join('');
  const total = count((run) => run.entries) + filtered + dropped;
  return `Total: ${plural(total, 'result')} from ${plural(fileCount, 'file')} ${describeTests(tests)}${left}`;
}

/** Whether nothing may be sent: `--dry-run`, or the command of a `probara run --dry-run`. */
export function isDryRun(values: ReadonlyMap<string, OptionValue>, io: CliIO): boolean {
  return values.get('dry-run') === true || isWrappedDryRun(io.env);
}

/** The exit code of a dry run, and why it is 1 when it is. */
export function endDryRun(invalid: number, logger: CommandContext['logger']): number {
  if (invalid > 0) {
    logger.error(`Exit 1: ${plural(invalid, 'invalid result')} that a real import would not send`);
  }
  return invalid > 0 ? EXIT_REPORTING_FAILED : EXIT_OK;
}

/** The flags `--no-source` leaves without effect. */
const SOURCE_FLAGS = [
  'branch',
  'commit',
  'build-url',
  'repository',
  'commit-author',
  'pull-request-number',
  'pull-request-url',
  'workflow',
  'job',
  'job-url',
  'ci-run-id',
  'machine',
];

/** Says which flags `--no-source` leaves without effect. */
export function warnIgnoredSource(
  values: ReadonlyMap<string, OptionValue>,
  logger: CommandContext['logger'],
): void {
  if (values.get('source') !== false) return;
  const ignored = SOURCE_FLAGS.filter((name) => values.has(name)).map((name) => `--${name}`);
  if (ignored.length > 0) {
    logger.warn(`Ignored ${ignored.join(', ')}: --no-source sends no source`);
  }
}

/** Whether the summary of a command goes anywhere a script can read it. */
export function wantsSummary(values: ReadonlyMap<string, OptionValue>): boolean {
  return values.get('json') === true || (stringOf(values, 'summary-file')?.trim() ?? '') !== '';
}

/** Writes the summary of a command where `--json` and `--summary-file` ask for it. */
export async function writeSummary(
  document: unknown,
  values: ReadonlyMap<string, OptionValue>,
  { io, logger, output }: Pick<CommandContext, 'io' | 'logger' | 'output'>,
): Promise<void> {
  if (values.get('json') === true) output.json(document);
  const path = stringOf(values, 'summary-file')?.trim() ?? '';
  if (path === '') return;
  try {
    const file = resolve(io.cwd, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, output.jsonText(document));
  } catch (error) {
    logger.warn(
      `Could not write the summary to ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** The failures of a dry run, with the case of each one the policy knows. */
function failedTestsOf({ quarantined, blocking }: QuarantineSummary): FailedTest[] {
  return [
    ...quarantined.map((test) => ({ ...test, quarantined: true })),
    ...blocking.map((test) => ({ ...test, quarantined: false })),
  ];
}

export async function printDryRun(
  config: ResolvedConfig,
  results: readonly TestResultInput[],
  imported: {
    /** What the JSON document says of the input, after `exitCode`: `{ files }`. */
    document: Record<string, unknown>;
    /** The files the results came from. */
    fileCount: number;
    tests: Tests;
    /** What quarantine would do, when it was asked. */
    quarantine?: QuarantineSummary | undefined;
    values: ReadonlyMap<string, OptionValue>;
    /** What the command exits with, given the results a real import could not send. */
    exitCodeOf: (invalid: number) => number;
    /** Whether the project is known, so entries of unlisted projects can be told apart. */
    routed: boolean;
  },
  context: Pick<CommandContext, 'io' | 'logger' | 'output'>,
): Promise<number> {
  const { logger, output } = context;
  const run = dryRunOf(config, results, imported.routed, logger);
  const { invalid, entries, filtered, dropped } = run;
  const exitCode = imported.exitCodeOf(invalid);
  const { fileCount, tests, quarantine, values } = imported;
  await writeSummary(
    {
      dryRun: true,
      exitCode,
      ...imported.document,
      tests,
      invalid,
      entries,
      filtered,
      dropped,
      ...(quarantine === undefined ? {} : { failedTests: failedTestsOf(quarantine), quarantine }),
    },
    values,
    context,
  );
  if (values.get('json') !== true) {
    for (const line of run.lines) output.line(line);
    output.line(dryRunTotal([run], fileCount, tests));
  }
  logger.info('Dry run: nothing was sent');
  return exitCode;
}

/** The seams of `io` and the CLI logger, for a core call. */
export function runtimeOf(io: CliIO, logger: CommandContext['logger']) {
  return {
    logger,
    env: io.env,
    ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
    ...(io.git === undefined ? {} : { git: io.git }),
    ...(io.sleep === undefined ? {} : { sleep: io.sleep }),
    ...(io.now === undefined ? {} : { now: io.now }),
  };
}

/**
 * `resultsFile` from `--results-file`, else from `PROBARA_RESULTS_FILE`, relative to the current
 * directory of the command (core would resolve the variable against the process's).
 */
export function resultsFileOption(
  values: ReadonlyMap<string, OptionValue>,
  io: CliIO,
): { resultsFile?: string } {
  const path = stringOf(values, 'results-file')?.trim() || io.env.PROBARA_RESULTS_FILE?.trim();
  return path === undefined || path === '' ? {} : { resultsFile: resolve(io.cwd, path) };
}
