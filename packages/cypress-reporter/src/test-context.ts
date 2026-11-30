/**
 * `@probara/cypress-reporter/test-context`: one line in the Cypress support file, next to
 * `@probara/cypress-reporter/support`, tells the app under test which test runs, so the Probara
 * error SDKs link its errors to that test's result in the run:
 *
 * ```js
 * import '@probara/cypress-reporter/test-context';
 * ```
 *
 * Before each test it asks the plugin (`setupNodeEvents`) for the run the results go into and the
 * key the test is reported with; then every window the test loads gets
 * `globalThis.__PROBARA_TEST_CONTEXT__ = { runUlid, automationKey }` before its scripts run
 * (`@probara/browser` reads it), and every request of the app carries the `probara-test-context`
 * header (`@probara/node` reads it). Without the plugin, or without a run, nothing is added, and
 * nothing here ever fails a test. Node-free: it loads in the spec frame.
 */
import {
  TEST_CONTEXT_GLOBAL,
  TEST_CONTEXT_HEADER,
  testContextHeader,
  type TestContext,
} from '@probara/core/browser';
import { browserContext } from './support.js';
import { readSettings, type CypressChain, type SupportContext } from './support-api.js';

/** What the test context uses of the `cy` chain beyond what the helpers use. */
export interface TestContextChain extends CypressChain {
  on?(event: 'window:before:load', listener: (window: Record<string, unknown>) => void): void;
  intercept?(
    matcher: { url: string; middleware: boolean },
    handler: (request: { headers: Record<string, string | string[]> }) => void,
  ): CypressChain;
}

/** The plugin's answer, or `undefined` for anything but a run and a key. */
export function testContextOf(answer: unknown): TestContext | undefined {
  if (typeof answer !== 'object' || answer === null) return undefined;
  const { runUlid, automationKey } = answer as Record<string, unknown>;
  if (typeof runUlid !== 'string' || runUlid === '') return undefined;
  if (typeof automationKey !== 'string' || automationKey === '') return undefined;
  return { runUlid, automationKey };
}

/** Sets the test context on every window the test loads, and on every request of the app. */
function apply(chain: TestContextChain, context: TestContext): void {
  chain.on?.('window:before:load', (window) => {
    window[TEST_CONTEXT_GLOBAL] = { ...context };
  });
  const header = testContextHeader(context);
  chain.intercept?.({ url: '**', middleware: true }, (request) => {
    request.headers[TEST_CONTEXT_HEADER] = header;
  });
}

/**
 * Registers the root `beforeEach` that asks the plugin for the test context of each test. Does
 * nothing without a Cypress, and asks nothing of a run without the plugin. Never throws.
 */
export function installTestContext(context: SupportContext): void {
  try {
    const hooks = context.hooks();
    if (hooks === undefined) return;
    hooks.beforeEach(() => {
      if (readSettings(context) === undefined) return;
      const chain = context.cy() as TestContextChain | undefined;
      if (chain === undefined || typeof chain.task !== 'function') return;
      const cypress = context.cypress();
      const titlePath = cypress?.currentTest?.titlePath;
      chain
        .task(
          'probara',
          {
            kind: 'test-context',
            file: cypress?.spec.relative ?? '',
            titlePath: Array.isArray(titlePath) ? titlePath.map((each) => String(each)) : [],
          },
          { log: false },
        )
        .then((answer) => {
          const value = testContextOf(answer);
          if (value !== undefined) apply(chain, value);
        });
    });
  } catch {
    // Every test runs as it would without the test context.
  }
}

installTestContext(browserContext());
