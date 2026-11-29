/**
 * `@probara/playwright-reporter/test-context`: `test` and `expect` that tell the app under test which
 * test runs, so the Probara error SDKs link its errors to that test's result in the run:
 *
 * ```ts
 * import { test, expect } from '@probara/playwright-reporter/test-context';
 * ```
 *
 * Every page of a test's browser context gets `globalThis.__PROBARA_TEST_CONTEXT__ = { runUlid,
 * automationKey }` before its scripts run (`@probara/browser` reads it), and every request of the
 * context and of `request` carries the `probara-test-context` header (`@probara/node` reads it).
 * The run is the one this reporter reports into, opened before the tests start; the key is the one
 * it reports the test with. Without the reporter, or without a run, nothing is added, and nothing
 * here ever fails a test.
 */
import { test as base, expect, type TestInfo } from '@playwright/test';
import {
  buildAutomationKey,
  TEST_CONTEXT_GLOBAL,
  TEST_CONTEXT_HEADER,
  testContextHeader,
  type TestContext,
} from '@probara/core';
import {
  readTestContextRun,
  requestTestContext,
  TEST_CONTEXT_FILE_ENV,
  type TestContextRun,
} from './test-context-run.js';
import { titlePathIdentity } from './translate.js';

requestTestContext();

/** The run of this worker, once the reporter wrote it; looked for again until then. */
let known: TestContextRun | undefined;

async function runOf(): Promise<TestContextRun | undefined> {
  if (known !== undefined) return known;
  const file = process.env[TEST_CONTEXT_FILE_ENV];
  if (file === undefined || file === '') return undefined;
  const run = await readTestContextRun(file);
  if (run !== undefined) known = run;
  return run;
}

async function contextOf(testInfo: TestInfo): Promise<TestContext | undefined> {
  try {
    const run = await runOf();
    if (run === undefined) return undefined;
    const { identity } = titlePathIdentity(
      ['', testInfo.project.name, ...testInfo.titlePath],
      run.projectCodes,
    );
    return {
      runUlid: run.runUlid,
      automationKey: buildAutomationKey(identity, { rootDir: run.rootDir }),
    };
  } catch {
    return undefined;
  }
}

const contexts = new WeakMap<TestInfo, Promise<TestContext | undefined>>();

/** The test context of the running test: its run and automation key, or `undefined` without a run. */
export function testContextOf(testInfo: TestInfo): Promise<TestContext | undefined> {
  let context = contexts.get(testInfo);
  if (context === undefined) {
    context = contextOf(testInfo);
    contexts.set(testInfo, context);
  }
  return context;
}

function setGlobal({ name, value }: { name: string; value: TestContext }): void {
  (globalThis as Record<string, unknown>)[name] = value;
}

/** Playwright's `test`, telling the app under test which test runs. */
export const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, use, testInfo) => {
    const context = await testContextOf(testInfo);
    await use(
      context === undefined
        ? extraHTTPHeaders
        : { ...extraHTTPHeaders, [TEST_CONTEXT_HEADER]: testContextHeader(context) },
    );
  },
  context: async ({ context }, use, testInfo) => {
    const value = await testContextOf(testInfo);
    if (value !== undefined) {
      try {
        await context.addInitScript(setGlobal, { name: TEST_CONTEXT_GLOBAL, value });
      } catch {
        // A context that refuses the script runs the test without it.
      }
    }
    await use(context);
  },
});

export { expect };
