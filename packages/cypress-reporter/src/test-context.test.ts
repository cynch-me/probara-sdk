import { describe, expect, it } from 'vitest';
import type { CypressChain, SupportContext } from './support-api.js';
import { installTestContext, testContextOf } from './test-context.js';

const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2W3';
const KEY = 'cypress/e2e/cart.cy.js > Cart adds an item';

/** A spec frame: its root beforeEach, a `cy` that answers the task, and what the test context set. */
function frame({ exposed = true, answer }: { exposed?: boolean; answer: unknown }) {
  const beforeEach: (() => void)[] = [];
  const tasks: unknown[] = [];
  const windows: ((window: Record<string, unknown>) => void)[] = [];
  const intercepts: {
    matcher: unknown;
    handler: (request: { headers: Record<string, string> }) => void;
  }[] = [];
  const chain = {
    task(_name: string, payload: unknown) {
      tasks.push(payload);
      return { then: (callback: (subject: unknown) => unknown) => callback(answer) };
    },
    then: () => chain,
    on: (_event: string, listener: (window: Record<string, unknown>) => void) =>
      windows.push(listener),
    intercept: (
      matcher: unknown,
      handler: (request: { headers: Record<string, string> }) => void,
    ) => {
      intercepts.push({ matcher, handler });
      return chain;
    },
  } as unknown as CypressChain;
  const context = {
    cypress: () => ({
      spec: { relative: 'cypress/e2e/cart.cy.js' },
      currentTest: { titlePath: ['Cart', 'adds an item'] },
      expose: () => (exposed ? { version: '0.4.0' } : undefined),
    }),
    cy: () => chain,
    hooks: () => ({
      before: () => {},
      beforeEach: (fn: () => void) => beforeEach.push(fn),
      afterEach: () => {},
    }),
  } as unknown as SupportContext;
  installTestContext(context);
  return {
    run: () => {
      for (const hook of beforeEach) hook();
    },
    tasks,
    loadWindow: () => {
      const window: Record<string, unknown> = {};
      for (const listener of windows) listener(window);
      return window;
    },
    request: () => {
      const request = { headers: {} as Record<string, string> };
      for (const { handler } of intercepts) handler(request);
      return request.headers;
    },
    intercepts,
  };
}

describe('the test context of a Cypress test', () => {
  it('asks the plugin for the test, then sets the global on each window and the header on each request', () => {
    const spec = frame({ answer: { runUlid: RUN, automationKey: KEY } });
    spec.run();
    expect(spec.tasks).toEqual([
      { kind: 'test-context', file: 'cypress/e2e/cart.cy.js', titlePath: ['Cart', 'adds an item'] },
    ]);
    expect(spec.loadWindow()).toEqual({
      __PROBARA_TEST_CONTEXT__: { runUlid: RUN, automationKey: KEY },
    });
    expect(spec.intercepts.map(({ matcher }) => matcher)).toEqual([
      { url: '**', middleware: true },
    ]);
    expect(spec.request()).toEqual({
      'probara-test-context': `run_ulid=${RUN};automation_key=${encodeURIComponent(KEY)}`,
    });
  });

  it('sets nothing when the plugin has no run, and asks nothing without the plugin', () => {
    const noRun = frame({ answer: null });
    noRun.run();
    expect(noRun.loadWindow()).toEqual({});
    expect(noRun.intercepts).toEqual([]);

    const noPlugin = frame({ exposed: false, answer: { runUlid: RUN, automationKey: KEY } });
    noPlugin.run();
    expect(noPlugin.tasks).toEqual([]);
    expect(noPlugin.intercepts).toEqual([]);
  });

  it('reads only a run and a key from the answer', () => {
    expect(testContextOf({ runUlid: RUN, automationKey: KEY })).toEqual({
      runUlid: RUN,
      automationKey: KEY,
    });
    for (const answer of [
      null,
      undefined,
      'x',
      { runUlid: RUN },
      { runUlid: '', automationKey: KEY },
    ]) {
      expect(testContextOf(answer)).toBeUndefined();
    }
  });
});
