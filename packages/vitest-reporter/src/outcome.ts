/**
 * What failed in a Vitest run, for the exit code: its tests, and everything else Vitest fails a run
 * for. Vitest sets the exit code before it calls `onTestRunEnd`, and checks the coverage thresholds
 * after it, so a reporter can take back the failure of the tests and nothing that comes later.
 */
import { normalizeTestFile, type RunOutcome, type TestResultInput } from '@probara/core';
import type { TestCase, TestModule } from 'vitest/node';

export interface RunFacts {
  modules: readonly TestModule[];
  /** Why the run ended: `passed`, `failed` or `interrupted`. */
  reason: unknown;
  /** The errors outside any test, which fail the run unless the config ignores them. */
  unhandledErrors: readonly unknown[];
  /** The Vitest root, which the names of the files are relative to. */
  root: string;
  config: { bail?: unknown; dangerouslyIgnoreUnhandledErrors?: unknown; experimental?: unknown };
  /** The last failed attempt of each test, by Vitest's id, as it was handed to core. */
  failedAttempts: ReadonlyMap<string, TestResultInput>;
  /** Whether a new test that both passed and failed fails the run. */
  failOnFlaky: boolean;
}

function labelOf(test: TestCase, root: string): string {
  return `${normalizeTestFile(test.module.moduleId, root)} > ${test.fullName}`;
}

function messageOf(error: unknown): string {
  const message: unknown =
    typeof error === 'object' && error !== null ? Reflect.get(error, 'message') : error;
  return typeof message === 'string' ? (message.split('\n')[0] ?? '') : 'no message';
}

/** Whether an attempt of a repeated new test passed: one that recorded no error. */
function passedOnce(test: TestCase): boolean {
  return (
    test
      .meta()
      .probara?.attempts?.some(({ errors }) => errors === undefined || errors.length === 0) === true
  );
}

/** Whether Vitest fails the run for slow imports, which it only says while the reporters run. */
function failsOnSlowImports({ experimental }: RunFacts['config']): boolean {
  const durations: unknown =
    typeof experimental === 'object' && experimental !== null
      ? Reflect.get(experimental, 'importDurations')
      : undefined;
  return (
    typeof durations === 'object' &&
    durations !== null &&
    Reflect.get(durations, 'failOnDanger') === true
  );
}

export function runOutcomeOf(facts: RunFacts): RunOutcome {
  const { modules, reason, unhandledErrors, root, config, failedAttempts, failOnFlaky } = facts;
  const failures: TestResultInput[] = [];
  const flakyNewTests: TestResultInput[] = [];
  const otherFailures: string[] = [];
  let failed = 0;
  for (const module of modules) {
    const before = failed + otherFailures.length;
    for (const error of module.errors()) {
      otherFailures.push(
        `${normalizeTestFile(module.moduleId, root)} failed outside its tests: ${messageOf(error)}`,
      );
    }
    for (const suite of module.children.allSuites()) {
      for (const error of suite.errors()) {
        otherFailures.push(
          `A hook of ${normalizeTestFile(module.moduleId, root)} > ${suite.fullName} failed: ${messageOf(error)}`,
        );
      }
    }
    for (const test of module.children.allTests()) {
      if (test.result().state !== 'failed') continue;
      failed += 1;
      const input = failedAttempts.get(test.id);
      if (input === undefined) {
        otherFailures.push(`Failed, and is not reported to Probara: ${labelOf(test, root)}`);
      } else {
        const flakyNew = !failOnFlaky && test.meta().probara?.newTest === true && passedOnce(test);
        (flakyNew ? flakyNewTests : failures).push(input);
      }
    }
    if (module.state() === 'failed' && failed + otherFailures.length === before) {
      otherFailures.push(`${normalizeTestFile(module.moduleId, root)} failed`);
    }
  }
  if (reason === 'interrupted') otherFailures.push('The run was interrupted');
  if (typeof config.bail === 'number' && config.bail > 0 && failed >= config.bail) {
    otherFailures.push(`bail stopped the run after ${String(config.bail)} failed`);
  }
  if (config.dangerouslyIgnoreUnhandledErrors !== true) {
    for (const error of unhandledErrors) otherFailures.push(`Unhandled error: ${messageOf(error)}`);
  }
  if (failed > 0 && failsOnSlowImports(config)) {
    otherFailures.push('importDurations.failOnDanger may fail the run');
  }
  const fails = failed + otherFailures.length > 0;
  return { failures, flakyNewTests, otherFailures, originalExitCode: fails ? 1 : 0 };
}
