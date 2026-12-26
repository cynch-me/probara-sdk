/**
 * What failed in a `cypress run`, and the way its exit code can change: Cypress ends with the number
 * of failed tests it counted itself, whatever a plugin does to the results it is handed (measured on
 * 16.1.1), so the verdict of quarantine goes to `probara run`, the command that started it.
 */
import {
  RUN_COMMAND_VARIABLE,
  verdictFileOf,
  writeRunVerdict,
  type QuarantineSummary,
  type RunOutcome,
  type TestResultInput,
} from '@probara/core';
import type { CypressRunResults, CypressSpecStats } from './cypress.js';

/** Why the exit code of a `cypress run` started without `probara run` stays as it is. */
export const NEEDS_THE_COMMAND =
  'only quarantined tests failed, but Cypress sets its exit code itself: start it with "probara run -- cypress run"';

/** The hooks Cypress reports as the failure of a test that is not to blame. */
const SUITE_HOOK = /^(?:.* )?"(?:before|after) all" hook(?: for ".*")?$/s;

/** What failed, collected spec by spec. */
export interface FailureTally {
  /** The tests whose last attempt failed. */
  readonly failures: TestResultInput[];
  readonly otherFailures: string[];
}

export function newTally(): FailureTally {
  return { failures: [], otherFailures: [] };
}

function count(amount: number, one: string, many: string): string {
  return `${String(amount)} ${amount === 1 ? one : many}`;
}

/**
 * Adds a spec that ended: `last` holds the last result of each of its tests. A failure of Cypress's
 * count that no reported test explains counts too, whatever it was.
 */
export function addSpec(
  tally: FailureTally,
  spec: string,
  last: Iterable<TestResultInput>,
  stats: CypressSpecStats | undefined,
): void {
  let explained = 0;
  for (const input of last) {
    if (input.status !== 'failed' && input.status !== 'blocked') continue;
    explained += 1;
    const title = input.identity.titlePath.join(' ');
    if (SUITE_HOOK.test(title)) tally.otherFailures.push(`A hook of ${spec} failed: ${title}`);
    else tally.failures.push(input);
  }
  const failures = stats?.failures ?? 0;
  if (failures !== explained) {
    tally.otherFailures.push(
      `${spec}: Cypress counts ${count(failures, 'failed test', 'failed tests')}, and ${String(explained)} reported`,
    );
  }
  const skipped = stats?.skipped ?? 0;
  if (skipped > 0) {
    tally.otherFailures.push(
      `${spec}: a failing hook left ${count(skipped, 'test', 'tests')} without running`,
    );
  }
}

/**
 * The result that decides on a test, out of those of its attempts: the last one, as Cypress does,
 * unless the test is a repeated new one. That one passes with any attempt that passed, or with
 * `failOnFlaky` only when none failed.
 */
export function decidingResult(
  attempts: readonly TestResultInput[],
  failOnFlaky: boolean,
): TestResultInput | undefined {
  const last = attempts.at(-1);
  if (last?.repeat === undefined) return last;
  const passed = attempts.findLast((attempt) => attempt.status === 'passed');
  const failed = attempts.findLast((attempt) => attempt.status === 'failed');
  return failOnFlaky ? (failed ?? passed) : (passed ?? failed);
}

/** The codes Cypress ends with for `failed` tests: their number, or 1 with `--posix-exit-codes`. */
export function exitCodesOf(failed: number, env: Record<string, string | undefined>): number[] {
  const commands = [env[RUN_COMMAND_VARIABLE], env.npm_lifecycle_script];
  if (commands.some((command) => command?.includes('--posix-exit-codes') === true)) return [1];
  // A POSIX system keeps the low byte of an exit code.
  return [...new Set([failed, failed % 256])].filter((code) => code !== 0);
}

/** The outcome of the run; `undefined` when Cypress did not say how it ended. */
export function runOutcomeOf(
  tally: FailureTally,
  results: CypressRunResults | undefined,
  env: Record<string, string | undefined>,
): RunOutcome | undefined {
  if (results === undefined) return undefined;
  const otherFailures = [...tally.otherFailures];
  if (results.status === 'failed') {
    otherFailures.push(`Cypress could not run: ${results.message ?? 'no reason given'}`);
  }
  const total = results.totalFailed ?? 0;
  if (tally.failures.length + otherFailures.length === 0 && total > 0) {
    otherFailures.push(`Cypress counts ${count(total, 'failed test', 'failed tests')}`);
  }
  const failed = tally.failures.length + otherFailures.length > 0;
  return {
    failures: tally.failures,
    otherFailures,
    originalExitCode: failed ? (exitCodesOf(total, env)[0] ?? 1) : 0,
    ...(verdictFileOf(env) === undefined ? { exitCodeFixed: NEEDS_THE_COMMAND } : {}),
  };
}

/** Hands the decision to `probara run`, when it started this Cypress. */
export function handOver(
  summary: QuarantineSummary | undefined,
  results: CypressRunResults | undefined,
  env: Record<string, string | undefined>,
): boolean {
  const file = verdictFileOf(env);
  if (file === undefined || summary === undefined) return true;
  return writeRunVerdict(file, {
    client: 'probara-cypress-reporter',
    status: summary.status,
    exitCodes: exitCodesOf(results?.totalFailed ?? 0, env),
  });
}
