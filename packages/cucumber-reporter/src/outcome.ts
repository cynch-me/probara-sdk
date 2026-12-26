/**
 * What failed in a Cucumber run, for its exit code. Cucumber sets the code once every formatter
 * ended, and leaves a formatter no way to change it: the formatter takes it back when the process
 * is about to end on its own (`beforeExit`), which a crash, an error of another formatter or
 * `--exit` never reaches.
 */
import { basename } from 'node:path';
import type { RunOutcome, TestResultInput } from '@probara/core';
import type { CucumberAttempt } from './translate.js';

/** The last attempt of one execution of a scenario. */
export interface EndedScenario {
  /** Cucumber's id of the scenario: the same for its repeats. */
  id: string;
  name: string;
  /** The result sent; none for a scenario that cannot be reported. */
  input: TestResultInput | undefined;
  /** Every status of its steps and hooks, as Cucumber names them. */
  statuses: readonly string[];
  /** Whether no step nor hook of it was started, as `--fail-fast` leaves the rest of a run. */
  neverRan: boolean;
}

export interface CucumberRunFacts {
  scenarios: readonly EndedScenario[];
  /** The `testRunFinished` message; none for a run that stopped before it, as on a parse error. */
  finished: { success: boolean; exception?: unknown } | undefined;
  /** The failed `BeforeAll` and `AfterAll` hooks, one line each. */
  hookFailures: readonly string[];
  /** The scenarios that ran more than once because the project does not know them. */
  repeated: ReadonlySet<string>;
  failOnFlaky: boolean;
}

/** The last attempt of an execution, as the formatter keeps it. */
export function endedScenario(
  attempt: CucumberAttempt,
  input: TestResultInput | undefined,
): EndedScenario {
  const results = Object.values(attempt.stepResults).filter((result) => result !== undefined);
  return {
    id: attempt.pickle.id,
    name: attempt.pickle.name,
    input,
    statuses: results.map(({ status }) => status),
    neverRan:
      results.length > 0 &&
      results.every(
        ({ status, duration }) =>
          status === 'SKIPPED' && duration.seconds === 0 && duration.nanos === 0,
      ),
  };
}

export function runOutcomeOf(facts: CucumberRunFacts): RunOutcome {
  const { scenarios, finished, repeated, failOnFlaky } = facts;
  if (finished?.success === true) return { failures: [], originalExitCode: 0 };
  /** By scenario: one that failed in several repeats is one failure. */
  const failed = new Map<string, TestResultInput>();
  const flaky = new Map<string, TestResultInput>();
  const otherFailures = [...facts.hookFailures];
  const passed = new Set(
    scenarios.flatMap(({ id, input }) => (input?.status === 'passed' ? [id] : [])),
  );
  const isFailure = ({ statuses }: EndedScenario): boolean =>
    statuses.some((status) => status === 'FAILED' || status === 'AMBIGUOUS');
  for (const scenario of scenarios) {
    const { id, name, input, statuses } = scenario;
    if (isFailure(scenario)) {
      if (input?.status !== 'failed') {
        otherFailures.push(`Failed, and is not reported to Probara: ${name}`);
      } else if (repeated.has(id) && passed.has(id) && !failOnFlaky) flaky.set(id, input);
      else failed.set(id, input);
    } else if (statuses.includes('UNDEFINED') || statuses.includes('PENDING')) {
      otherFailures.push(`Has a step that is not defined, or is pending: ${name}`);
    }
  }
  const failures = [...failed.values()];
  const flakyNewTests = [...flaky.values()];
  const neverRan = scenarios.filter((scenario) => scenario.neverRan).length;
  if (failures.length + flakyNewTests.length > 0 && neverRan > 0) {
    otherFailures.push(
      `${String(neverRan)} ${neverRan === 1 ? 'scenario' : 'scenarios'} did not run (--fail-fast)`,
    );
  }
  if (finished === undefined) otherFailures.push('Cucumber stopped before the end of the run');
  else if (finished.exception !== undefined) otherFailures.push('Cucumber failed during the run');
  if (failures.length + flakyNewTests.length + otherFailures.length === 0) {
    otherFailures.push('Cucumber says the run failed, and no scenario did');
  }
  return { failures, flakyNewTests, otherFailures, originalExitCode: 1 };
}

const API =
  'the formatter changes the exit code of the cucumber-js command alone, and this run was started by a script';
const FORCED =
  'cucumber-js --exit ends the process before the formatter can change its exit code: leave it out';

/** Why the exit code cannot be changed in this process; `undefined` when it can. */
export function fixedExitCode(argv: readonly string[]): string | undefined {
  if (!/^cucumber(?:-js)?(?:\.[cm]?js)?$/.test(basename(argv[1] ?? ''))) return API;
  return argv.includes('--exit') || argv.includes('--force-exit') ? FORCED : undefined;
}

/** Ends the process with 0 when Cucumber set 1 and nothing else happened; `warn` says otherwise. */
export function excuseExitCode(warn: (message: string) => void): void {
  process.once('beforeExit', () => {
    if (Number(process.exitCode) === 1) process.exitCode = 0;
  });
  process.once('exit', (code) => {
    if (code !== 0) {
      warn(
        `Cucumber exits ${String(code)} all the same: something failed after its scenarios (another formatter), or forceExit ended the process`,
      );
    }
  });
}
