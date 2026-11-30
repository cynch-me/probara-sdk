/**
 * The test context: what a reporter tells the app under test about the test that runs, so the
 * Probara error SDKs link the errors it raises to that test's result. `@probara/browser` reads
 * {@link TEST_CONTEXT_GLOBAL} on the page, `@probara/node` the {@link TEST_CONTEXT_HEADER} of a
 * request. Pure: a Cypress support file loads it in the browser.
 */

/** The global of the page under test: `{ runUlid, automationKey }`. */
export const TEST_CONTEXT_GLOBAL = '__PROBARA_TEST_CONTEXT__';

/** The request header the browser sends while a test runs. */
export const TEST_CONTEXT_HEADER = 'probara-test-context';

/** The run a reporter reports into, and the automation key of the test that runs. */
export interface TestContext {
  runUlid: string;
  automationKey: string;
}

/** The value of {@link TEST_CONTEXT_HEADER}: `run_ulid=<ULID>;automation_key=<percent-encoded key>`. */
export function testContextHeader(context: TestContext): string {
  return `run_ulid=${context.runUlid};automation_key=${encodeURIComponent(context.automationKey)}`;
}
