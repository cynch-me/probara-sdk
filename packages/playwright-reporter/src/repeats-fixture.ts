/**
 * `@probara/playwright-reporter/repeats`: `test` and `expect` that repeat a new test by how long its
 * first attempt took:
 *
 * ```ts
 * import { test, expect } from '@probara/playwright-reporter/repeats';
 * ```
 *
 * A copy of `repeatEach` that is one too many ends as skipped, before its `beforeEach` hooks, its
 * fixtures and its body. The copies of a serial group run whole or not at all. Nothing changes for any other test, nor without the reporter.
 */
import { test as base, expect } from '@playwright/test';
import { LEFT_OUT_ANNOTATION, mayRepeat } from './repeat-limits.js';

/** Playwright's `test`, whose copies ask the reporter whether to run. */
export const test = base.extend<{ probaraRepeats: undefined }>({
  probaraRepeats: [
    // eslint-disable-next-line no-empty-pattern -- external: Playwright reads the fixtures it needs from it.
    async ({}, use, testInfo) => {
      if (!(await mayRepeat(testInfo.testId, testInfo.repeatEachIndex))) {
        testInfo.annotations.push({ type: LEFT_OUT_ANNOTATION });
        testInfo.skip(true, 'Probara: the first attempt took too long for this repeat');
      }
      await use(undefined);
    },
    // With a time of its own, the wait is no part of the timeout nor of the duration of the test.
    { auto: true, box: true, timeout: 0 },
  ],
});

export { expect };
