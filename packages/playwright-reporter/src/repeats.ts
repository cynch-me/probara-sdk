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
import { REPEATS_FIXTURE, type MeasuredUnit } from './repeat-limits.js';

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

/** The part of a suite that says how its tests run; Playwright gives a reporter no public one. */
interface WithMode {
  _parallelMode?: unknown;
}

/** The outermost serial group around a test: Playwright runs, stops and retries it as one. */
function serialGroupOf(test: TestCase): Suite | undefined {
  let group: Suite | undefined;
  for (let suite: Suite | undefined = test.parent; suite !== undefined; suite = suite.parent) {
    if ((suite as WithMode)._parallelMode === 'serial') group = suite;
  }
  return group;
}

/** The place of a test in its project, the same for each of its copies. */
export function placeOf(test: TestCase): string {
  const { file, line, column } = test.location;
  return JSON.stringify([test.titlePath(), file, line, column]);
}

/** What repeats as one, the same for each of its copies: a serial group, or a test. */
function unitOf(test: TestCase): string {
  const group = serialGroupOf(test);
  if (group === undefined) return placeOf(test);
  const { file, line, column } = group.location ?? {};
  return JSON.stringify(['serial', group.titlePath(), file, line, column]);
}

/** What `preprocess` keeps for the rest of the run. */
export interface RepeatSelection {
  /** The copies that do not run. */
  excluded: TestCase[];
  /** The new tests that run more than once, by {@link placeOf}: a test of each project. */
  repeated: ReadonlySet<string>;
  /** How many they are, whatever the project. */
  repeatedTests: number;
  /** The new tests whose first attempt decides how many of their copies run. */
  measured: MeasuredUnit[];
  /** How many new tests are repeated by their timeout: without the import, or for `maxFailures`. */
  byTimeout: number;
  byMaxFailures: number;
  /** How many new tests do not repeat, as their serial group has tests that are not new. */
  heldBack: number;
  /** How many tests the project does not know, and why none is repeated although some are new. */
  newTests: number;
  tooMany: boolean;
}

/** The automation key of a test, the same for each of its copies. */
export function keyOf(test: RepeatableTest): string {
  return test.automationKey ?? buildAutomationKey(test.identity);
}

/** How a new test, or a new serial group, repeats. */
interface Repeating {
  how: 'measured' | 'timeout' | 'maxFailures';
  most: number;
  measured: MeasuredUnit & { copyIds: string[] };
}

/**
 * Which copies of the tests in `suite` run: every first copy, and those of a new test, or of a serial
 * group whose tests are all new. When its copies ask before they run, as many as the project repeats
 * the fastest test; else as many as its timeout allows, the longest its first attempt can last, so a
 * slow test is never repeated more than the project asks for. With `maxFailures` no copy asks: the
 * `afterEach` hook of one that is left out may fail, and Playwright would count it. Without a plan,
 * only first copies run.
 */
export function selectRepeats(
  suite: Suite,
  plan: RepeatPlan | undefined,
  options: {
    rootDir: string;
    maxFailures: number;
    identityOf: (test: TestCase) => RepeatableTest;
  },
): RepeatSelection {
  const tests = suite.allTests();
  const first = tests.filter((test) => test.repeatEachIndex === 0);
  const repeater =
    plan === undefined ? undefined : createNewTestRepeater(plan, { rootDir: options.rootDir });
  const keys = new Map(tests.map((test) => [test, keyOf(options.identityOf(test))]));
  const fresh = new Set(
    first
      .filter((test) => repeater?.isNew(options.identityOf(test)) === true)
      .map((test) => keys.get(test)),
  );
  const isFresh = (test: TestCase): boolean => fresh.has(keys.get(test));
  const tooMany = repeater?.tooManyNew(fresh.size, first.length) === true;
  const units = new Map<string, Repeating>();
  const heldBack = new Set<string | undefined>();
  if (repeater !== undefined && !tooMany) {
    const groups = new Map<string, TestCase[]>();
    for (const test of first) {
      const unit = unitOf(test);
      groups.set(unit, [...(groups.get(unit) ?? []), test]);
    }
    for (const [unit, group] of groups) {
      const running = group.filter(({ expectedStatus }) => expectedStatus !== 'skipped');
      const deciding = running.length > 0 ? running : group;
      const [test] = deciding;
      if (test === undefined || !deciding.every(isFresh)) {
        for (const each of deciding.filter(isFresh)) heldBack.add(keys.get(each));
        continue;
      }
      const repeatsByTimeout = deciding.every(({ timeout }) => timeout > 0)
        ? repeater.repeatsAfter(deciding.reduce((sum, { timeout }) => sum + timeout, 0))
        : 0;
      const how = !deciding.every(asksBeforeRepeating)
        ? 'timeout'
        : options.maxFailures > 0
          ? 'maxFailures'
          : 'measured';
      units.set(unit, {
        how,
        most: how === 'measured' ? repeater.maxRepeats : repeatsByTimeout,
        measured: {
          id: test.id,
          tests: deciding.map(({ id, timeout }) => ({ id, timeout })),
          copyIds: [],
          repeatsByTimeout,
        },
      });
    }
  }
  const repeated = new Set<string>();
  const kept = { measured: new Set(), timeout: new Set(), maxFailures: new Set() };
  const excluded = tests.filter((test) => {
    if (test.repeatEachIndex === 0) return false;
    const unit = units.get(unitOf(test));
    if (unit === undefined || test.repeatEachIndex > unit.most) return true;
    unit.measured.copyIds.push(test.id);
    kept[unit.how].add(keys.get(test));
    repeated.add(placeOf(test));
    return false;
  });
  return {
    excluded,
    repeated,
    repeatedTests: new Set([...kept.measured, ...kept.timeout, ...kept.maxFailures]).size,
    measured: [...units.values()]
      .filter(({ how, measured }) => how === 'measured' && measured.copyIds.length > 0)
      .map(({ measured }) => measured),
    byTimeout: kept.timeout.size,
    byMaxFailures: kept.maxFailures.size,
    heldBack: heldBack.size,
    newTests: fresh.size,
    tooMany,
  };
}
