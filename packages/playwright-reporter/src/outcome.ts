/**
 * What failed in a Playwright run, for the exit code: the tests, and everything else Playwright
 * fails a run for. Core only turns the exit code to 0 when nothing but quarantined tests (and new
 * tests that passed when repeated) failed, so whatever this module cannot explain has to be listed.
 */
import type {
  FullConfig,
  FullResult,
  Suite,
  TestCase,
  TestResult,
} from '@playwright/test/reporter';
import type { RunOutcome, TestResultInput } from '@probara/core';

/** What the reporter kept of the run. */
export interface RunFacts {
  config: FullConfig;
  suite: Suite;
  status: FullResult['status'];
  /** The errors Playwright gave outside a test (`onError`), as one line each. */
  errors: readonly string[];
  /** The last failed attempt of each test, as it was handed to core. */
  failedAttempts: ReadonlyMap<TestCase, TestResultInput>;
  /** The copies of new tests that ended without running: they say nothing, not even in a hook. */
  leftOut?: ReadonlySet<TestCase> | undefined;
  /** The new tests that were repeated, one of each project, and whether a flaky one fails the run. */
  repeated?: { groupOf(test: TestCase): string | undefined; failOnFlaky: boolean } | undefined;
}

/** The option of Playwright that fails a run for a flaky test. */
export const FAIL_ON_FLAKY = 'failOnFlakyTests';

const EXIT_CODES: Record<FullResult['status'], number> = {
  passed: 0,
  failed: 1,
  timedout: 1,
  interrupted: 130,
};

function labelOf(test: TestCase): string {
  return test
    .titlePath()
    .filter((title) => title !== '')
    .join(' › ');
}

/** Whether a `beforeAll` or `afterAll` hook failed in this attempt: Playwright fails one test for it. */
function sharedHookFailed(result: TestResult): boolean {
  const failed = (steps: TestResult['steps']): boolean =>
    steps.some(
      (step) =>
        (step.category === 'hook' &&
          step.error !== undefined &&
          /^(?:beforeAll|afterAll)\b/.test(step.title)) ||
        failed(step.steps),
    );
  return failed(result.steps);
}

/** Whether no attempt of a test that was meant to run ended: a serial group, a limit of failures... */
function neverRan(test: TestCase): boolean {
  return (
    test.expectedStatus !== 'skipped' &&
    test.results.every(({ status }) => status === 'skipped' || status === 'interrupted')
  );
}

/** Whether an attempt ended as the test expects; one that skipped itself did not pass. */
function passed(test: TestCase): boolean {
  return test.ok() && test.results.some(({ status }) => status === 'passed' || status === 'failed');
}

/** Up to three names, and how many more. */
function named(tests: readonly TestCase[]): string {
  const shown = tests.slice(0, 3).map(labelOf).join(', ');
  return tests.length > 3 ? `${shown} and ${tests.length - 3} more` : shown;
}

export function runOutcomeOf(facts: RunFacts): RunOutcome {
  const { config, status, errors, failedAttempts, repeated, leftOut } = facts;
  const all = facts.suite.allTests();
  const tests = all.filter((test) => leftOut?.has(test) !== true);
  const otherFailures: string[] = [...errors];
  if (status === 'interrupted') otherFailures.push('The run was interrupted');
  if (status === 'timedout') otherFailures.push('The run reached its globalTimeout');

  const groupOf = (test: TestCase) => repeated?.groupOf(test) ?? test;
  const ran = new Set(tests.filter((test) => !neverRan(test)).map(groupOf));
  // A repeated test ran when one of its copies did: a serial group stops where one of its tests fails.
  const unrun = tests.filter((test) => !ran.has(groupOf(test)));
  if (unrun.length > 0) otherFailures.push(`Did not run: ${named(unrun)}`);

  const flaky = tests.filter((test) => test.outcome() === 'flaky');
  // A Playwright that does not tell the reporter about failOnFlakyTests may have failed for it.
  const failOnFlaky = (config as { failOnFlakyTests?: boolean }).failOnFlakyTests;
  if (flaky.length > 0 && failOnFlaky !== false) {
    otherFailures.push(
      failOnFlaky === true
        ? `${FAIL_ON_FLAKY}: ${named(flaky)}`
        : `Flaky, and this Playwright does not say whether failOnFlakyTests is on: ${named(flaky)}`,
    );
  }

  const passedOnce = new Set(tests.filter(passed).map((test) => repeated?.groupOf(test)));
  const seen = new Set<string>();
  const failures: TestResultInput[] = [];
  const flakyNewTests: TestResultInput[] = [];
  for (const test of tests) {
    if (test.ok() || neverRan(test)) continue;
    if (test.results.some(sharedHookFailed)) {
      otherFailures.push(`A beforeAll or afterAll hook failed: ${labelOf(test)}`);
    }
    const input = failedAttempts.get(test);
    if (input === undefined) {
      otherFailures.push(`Failed, and is not reported to Probara: ${labelOf(test)}`);
      continue;
    }
    const group = repeated?.groupOf(test);
    // A new test that failed in several of its copies is one failure.
    if (group !== undefined) {
      if (seen.has(group)) continue;
      seen.add(group);
    }
    const flakyNew =
      group !== undefined && repeated?.failOnFlaky === false && passedOnce.has(group);
    (flakyNew ? flakyNewTests : failures).push(input);
  }
  const nothingFailed = failures.length + flakyNewTests.length + otherFailures.length === 0;
  // Playwright fails the run for an `afterEach` hook of a copy that did not run, too.
  const onlyLeftOut =
    nothingFailed && status === 'failed' && all.some((test) => leftOut?.has(test) && !test.ok());
  return {
    failures,
    flakyNewTests,
    otherFailures,
    originalExitCode: onlyLeftOut ? 0 : EXIT_CODES[status],
  };
}
