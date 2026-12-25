/**
 * What the exit code of a test command says next to the reports it wrote: the same rules for the
 * command `probara run` wraps and for the code an import is given (`--test-exit-code`).
 */
import type { RunOutcome } from '@probara/core';
import { BAZEL_TESTS_FAILED } from '../bazel/reports.js';
import { EXIT_OK } from '../exit-codes.js';
import type { GatheredReports, TestReport } from '../reports.js';

/** From here on, shells say a command could not run or was ended by a signal. */
export const FIRST_RESERVED_CODE = 126;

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

/** Why the exit code cannot come from failed tests alone; `undefined` when it can. */
export function unexpectedCode(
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

/** The exit code the tool of `reports` would give a failed test. */
export function failedTestsCodeOf(reports: readonly TestReport[], given: unknown): number {
  if (typeof given === 'number' && given !== EXIT_OK) return given;
  const [report] = reports;
  return FAILED_TESTS_CODES[report?.dialect ?? report?.format ?? '']?.[0] ?? 1;
}

/** The outcome of a test command, for quarantine to judge. */
export interface CommandOutcome {
  outcome: RunOutcome;
  /** Why the reports do not explain the exit code, one line each: none for a command that passed. */
  reasons: string[];
}

/**
 * Judges the exit code `code` of a test command by its `reports`. `doubts` are what else speaks
 * against them, such as a report that is missing.
 */
export function commandOutcome(
  { code, signal, failedTestsCode }: { code: number; signal?: string; failedTestsCode?: unknown },
  reports: readonly TestReport[],
  {
    failures,
    otherFailures,
    flakyNewTests = [],
  }: Pick<GatheredReports, 'failures' | 'otherFailures'> & Pick<RunOutcome, 'flakyNewTests'>,
  doubts: readonly string[],
): CommandOutcome {
  if (code === EXIT_OK) return { outcome: { failures: [], originalExitCode: code }, reasons: [] };
  const given = typeof failedTestsCode === 'number' ? failedTestsCode : undefined;
  const unexpected = unexpectedCode(code, signal, reports, given);
  const reasons = [
    ...(unexpected === undefined ? [] : [unexpected]),
    ...doubts,
    ...(reports.length > 0 && failures.length + otherFailures.length + flakyNewTests.length === 0
      ? ['no test of the reports failed']
      : []),
  ];
  return {
    outcome: {
      failures,
      flakyNewTests,
      otherFailures: [...reasons, ...otherFailures],
      originalExitCode: code,
    },
    reasons,
  };
}

/** What each report without a test says against its exit code. */
export function emptyReports(reports: readonly TestReport[]): string[] {
  return reports
    .filter(({ results }) => results.length === 0)
    .map(({ path }) => `${path} holds no test`);
}
