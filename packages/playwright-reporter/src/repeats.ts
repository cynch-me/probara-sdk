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
import { REPEATS_FIXTURE, type MeasuredTest } from './repeat-limits.js';

/** The part of a test that says which fixtures it uses; Playwright gives a reporter no public one. */
interface WithFixtures {
  _testType?: { fixtures?: Iterable<{ fixtures?: object }> };
}

/**
 * Whether the copies of a test ask before they run (`@probara/playwright-reporter/repeats`). When
 * Playwright does not say, they do not: its timeout decides then, which never repeats too much.
 */
function asksBeforeRepeating(test: TestCase): boolean {
  try {
    const added = [...((test as WithFixtures)._testType?.fixtures ?? [])];
    return added.some(({ fixtures }) => fixtures !== undefined && REPEATS_FIXTURE in fixtures);
  } catch {
    return false;
  }
}

/** The place of a test in its project, the same for each of its copies. */
function placeOf(test: TestCase): string {
  const { file, line, column } = test.location;
  return JSON.stringify([test.titlePath(), file, line, column]);
}

/** What `preprocess` keeps for the rest of the run. */
export interface RepeatSelection {
  /** The copies that do not run. */
  excluded: TestCase[];
  /** The automation keys of the new tests that run more than once. */
  repeatedKeys: ReadonlySet<string>;
  /** The new tests whose first attempt decides how many of their copies run. */
  measured: MeasuredTest[];
  /** How many new tests are repeated by their timeout. */
  byTimeout: number;
  /** How many tests the project does not know, and why none is repeated although some are new. */
  newTests: number;
  tooMany: boolean;
}

/** The automation key of a test, the same for each of its copies. */
export function keyOf(test: RepeatableTest): string {
  return test.automationKey ?? buildAutomationKey(test.identity);
}

/**
 * Which copies of the tests in `suite` run: every first copy, and those of a new test. When its copies
 * ask before they run, as many as the project repeats the fastest test; else as many as its timeout
 * allows, the longest its first attempt can last, so a slow test is never repeated more than the
 * project asks for. Without a plan, only first copies run.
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
  const measured = new Map<string, MeasuredTest & { copyIds: string[] }>();
  if (repeater !== undefined && !tooMany) {
    for (const test of first) {
      if (!asksBeforeRepeating(test) || !fresh.has(keyOf(options.identityOf(test)))) continue;
      const repeatsByTimeout = test.timeout > 0 ? repeater.repeatsAfter(test.timeout) : 0;
      measured.set(placeOf(test), { id: test.id, copyIds: [], repeatsByTimeout });
    }
  }
  const byTimeout = new Set<string>();
  const excluded = copies.filter((test) => {
    if (repeater === undefined || tooMany) return true;
    const key = keyOf(options.identityOf(test));
    if (!fresh.has(key)) return true;
    const asking = measured.get(placeOf(test));
    const timeoutRepeats = test.timeout > 0 ? repeater.repeatsAfter(test.timeout) : 0;
    if (test.repeatEachIndex > (asking === undefined ? timeoutRepeats : repeater.maxRepeats)) {
      return true;
    }
    if (asking === undefined) byTimeout.add(key);
    else asking.copyIds.push(test.id);
    repeatedKeys.add(key);
    return false;
  });
  return {
    excluded,
    repeatedKeys,
    measured: [...measured.values()].filter(({ copyIds }) => copyIds.length > 0),
    byTimeout: byTimeout.size,
    newTests: fresh.size,
    tooMany,
  };
}
