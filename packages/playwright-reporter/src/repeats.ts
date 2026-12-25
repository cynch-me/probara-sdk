/**
 * Repeating the new tests of a run. Playwright decides how many copies of a test there are
 * (`repeatEach`) before any runs, and only lets a reporter leave some out (`preprocess`, Playwright
 * 1.62): the config asks for the copies, and this module keeps those of the new tests.
 */
import type { Suite, TestCase } from '@playwright/test/reporter';
import {
  buildAutomationKey,
  createNewTestRepeater,
  type RepeatableTest,
  type RepeatPlan,
} from '@probara/core';

/** What `preprocess` keeps for the rest of the run. */
export interface RepeatSelection {
  /** The copies that do not run. */
  excluded: TestCase[];
  /** The automation keys of the new tests that run more than once. */
  repeatedKeys: ReadonlySet<string>;
  /** How many tests the project does not know, and why none is repeated although some are new. */
  newTests: number;
  tooMany: boolean;
}

/** The automation key of a test, the same for each of its copies. */
export function keyOf(test: RepeatableTest): string {
  return test.automationKey ?? buildAutomationKey(test.identity);
}

/**
 * Which copies of the tests in `suite` run: every first copy, and those of a new test up to the
 * number of repeats its timeout allows. The timeout is the longest its first attempt can last, so a
 * slow test is never repeated more than the project asks for. Without a plan, only first copies run.
 */
export function selectRepeats(
  suite: Suite,
  plan: RepeatPlan | undefined,
  options: { rootDir: string; identityOf: (test: TestCase) => RepeatableTest },
): RepeatSelection {
  const tests = suite.allTests();
  const copies = tests.filter((test) => test.repeatEachIndex > 0);
  const first = tests.filter((test) => test.repeatEachIndex === 0);
  const repeater =
    plan === undefined ? undefined : createNewTestRepeater(plan, { rootDir: options.rootDir });
  const fresh = new Set(
    repeater === undefined
      ? []
      : first
          .map(options.identityOf)
          .filter((test) => repeater.isNew(test))
          .map(keyOf),
  );
  const tooMany = repeater?.tooManyNew(fresh.size, first.length) === true;
  const repeatedKeys = new Set<string>();
  const excluded = copies.filter((test) => {
    if (repeater === undefined || tooMany) return true;
    const key = keyOf(options.identityOf(test));
    const repeats = test.timeout > 0 ? repeater.repeatsAfter(test.timeout) : 0;
    if (!fresh.has(key) || test.repeatEachIndex > repeats) return true;
    repeatedKeys.add(key);
    return false;
  });
  return { excluded, repeatedKeys, newTests: fresh.size, tooMany };
}
