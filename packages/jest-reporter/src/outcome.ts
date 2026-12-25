/**
 * What failed in a Jest run, for the exit code: its tests, and everything else Jest fails a run
 * for. Jest works out its exit code from the results it hands `onRunComplete`, after every reporter
 * ran: {@link excuseRun} takes the excused failures out of its counts, never out of its results.
 */
import type { RunOutcome, TestResultInput } from '@probara/core';

/** What the outcome reads of Jest's global config. */
export interface JestGlobalConfig {
  bail?: unknown;
  testFailureExitCode?: unknown;
  shard?: { shardIndex?: unknown; shardCount?: unknown } | null;
}

/** What the outcome reads and sets of the results of the run (`AggregatedResult`). */
export interface JestRunResults {
  numFailedTests: number;
  numRuntimeErrorTestSuites: number;
  numTotalTestSuites: number;
  wasInterrupted?: boolean;
  /** Set once every reporter ran. */
  success?: boolean;
  snapshot?: {
    failure?: boolean;
    unmatched?: number;
    unchecked?: number;
    filesRemoved?: number;
  };
  testResults: readonly {
    snapshot?: { unmatched?: number };
    testResults: readonly { status: string; failureMessages?: readonly string[] }[];
  }[];
}

/** The last attempt of a test, as the result of its file gave it. */
export interface FinalAttempt {
  /** What names it in a message: its file and its title. */
  label: string;
  /** The test, the same for every copy of a repeated one. */
  test: string;
  failed: boolean;
  /** What the reporter handed to core for it, if it did. */
  input: TestResultInput | undefined;
}

export interface RunFacts {
  config: JestGlobalConfig;
  results: JestRunResults;
  attempts: readonly FinalAttempt[];
  /** What failed outside a test, a line each: a file that did not run, a hook after its tests. */
  fileFailures: readonly string[];
  /** The tests that were repeated because they are new, and whether a flaky one fails the run. */
  repeated: ReadonlySet<string>;
  failOnFlaky: boolean;
}

function count(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

function plural(amount: number, one: string, many: string): string {
  return `${String(amount)} ${amount === 1 ? one : many}`;
}

/**
 * Whether the failed tests explain every snapshot that did not match: such a snapshot stops its
 * test, so a file cannot have more of them than tests that failed for one.
 */
function snapshotsExplained(results: JestRunResults): boolean {
  const { unchecked, filesRemoved } = results.snapshot ?? {};
  if (count(unchecked) > 0 || count(filesRemoved) > 0) return false;
  return results.testResults.every(({ snapshot, testResults }) => {
    const failedForOne = testResults.filter(
      ({ status, failureMessages }) =>
        status === 'failed' && failureMessages?.some((message) => /snapshot/i.test(message)),
    );
    return count(snapshot?.unmatched) <= failedForOne.length;
  });
}

/** The outcome of the run, or `undefined` when Jest does not hand its results over. */
export function runOutcomeOf(facts: RunFacts): RunOutcome {
  const { config, results, attempts, fileFailures, repeated, failOnFlaky } = facts;
  const otherFailures = [...fileFailures];
  const failed = attempts.filter((attempt) => attempt.failed);

  if (results.numRuntimeErrorTestSuites > fileFailures.length) {
    otherFailures.push(
      `${plural(results.numRuntimeErrorTestSuites, 'test file', 'test files')} failed to run`,
    );
  }
  if (results.numFailedTests !== failed.length) {
    otherFailures.push(
      `Jest counts ${plural(results.numFailedTests, 'failed test', 'failed tests')}, and the reporter saw ${String(failed.length)}`,
    );
  }
  if (results.wasInterrupted === true) otherFailures.push('The run was interrupted');
  const bail = count(config.bail);
  if (bail > 0 && results.numFailedTests >= bail) {
    otherFailures.push(`bail stopped the run after ${plural(bail, 'failure', 'failures')}`);
  }
  const unrun = results.numTotalTestSuites - results.testResults.length;
  if (unrun > 0) otherFailures.push(`${plural(unrun, 'test file', 'test files')} did not run`);
  if (results.snapshot?.failure === true && !snapshotsExplained(results)) {
    otherFailures.push('A snapshot is obsolete, or did not match outside a failed test');
  }

  const passed = new Set(
    attempts.filter((attempt) => !attempt.failed).map((attempt) => attempt.test),
  );
  const failures: TestResultInput[] = [];
  const flakyNewTests: TestResultInput[] = [];
  const named = new Set<string>();
  for (const { label, test, input } of failed) {
    if (input === undefined) {
      otherFailures.push(`Failed, and is not reported to Probara: ${label}`);
    } else {
      // A new test that failed in several of its repeats is one failure.
      if (repeated.has(test) && named.has(test)) continue;
      named.add(test);
      const flakyNew = !failOnFlaky && repeated.has(test) && passed.has(test);
      (flakyNew ? flakyNewTests : failures).push(input);
    }
  }
  const { testFailureExitCode } = config;
  const fails = failed.length + otherFailures.length > 0;
  return {
    failures,
    flakyNewTests,
    otherFailures,
    originalExitCode: fails
      ? typeof testFailureExitCode === 'number'
        ? testFailureExitCode
        : 1
      : 0,
  };
}

/** Makes Jest exit 0 for a run whose failures are all excused. */
export function excuseRun(results: JestRunResults): void {
  results.numFailedTests = 0;
  if (results.snapshot !== undefined) results.snapshot.failure = false;
}
