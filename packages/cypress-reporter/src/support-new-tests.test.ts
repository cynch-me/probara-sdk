import { describe, expect, it } from 'vitest';
import {
  installNewTests,
  REPEATS_UNSUPPORTED,
  type CypressTestStatus,
  type RunnerTest,
} from './support-new-tests.js';
import type { MetadataMessage } from '@probara/core/browser';
import { fakeBrowser } from '../test/support/browser-fakes.js';

const PLAN = {
  projectId: 'SHOP',
  createsCases: true,
  knownCases: ['SHOP-1'],
  failOnFlaky: false,
  steps: [{ underMs: 5000, repeats: 2 }],
  faultyMinTests: 30,
  faultyPercent: 30,
};

/** What Cypress decides by itself, told apart from what the rules do. */
const NATIVE: CypressTestStatus = {
  shouldAttemptsContinue: false,
  attempts: 1,
  outerStatus: 'passed',
};

function test(titlePath: string[], over: Partial<RunnerTest> = {}, retry = 0): RunnerTest {
  return {
    titlePath: () => titlePath,
    clone: () => test(titlePath, over, retry + 1),
    currentRetry: () => retry,
    calculateTestStatus: () => NATIVE,
    ...over,
  };
}

/** A spec with `tests`, once the plugin answered that all of them are new. */
function spec(tests: RunnerTest[], plan = PLAN) {
  const browser = fakeBrowser({ answer: () => ({ isNew: tests.map(() => true), plan }) });
  const cypress = browser.context.cypress();
  if (cypress === undefined) throw new Error('no Cypress');
  cypress.mocha = {
    getRootSuite: () => ({
      eachTest: (each) => {
        tests.forEach(each);
      },
    }),
  };
  const warnings: string[] = [];
  installNewTests(browser.context, (message) => warnings.push(message));
  browser.beforeEach();
  browser.flush();
  browser.beforeEach();
  return { browser, warnings };
}

/** Runs the attempts of `first` that take `outcomes` until Cypress is told to stop. */
function attempts(first: RunnerTest, outcomes: ('passed' | 'failed')[], ms = 10) {
  let current = first;
  const done: RunnerTest[] = [];
  for (const state of outcomes) {
    current.prevAttempts = [...done];
    current.state = state;
    current.duration = ms;
    current.hasAttemptPassed = state === 'passed';
    if (state === 'failed') current.err = { message: 'no' };
    const status = current.calculateTestStatus?.();
    done.push(current);
    if (status?.shouldAttemptsContinue !== true) return { status, last: current, ran: done.length };
    current = current.clone();
  }
  throw new Error('Cypress would run it again');
}

describe('a new test of the spec', () => {
  it('passes with one attempt that passed, whichever it was', () => {
    const fresh = test(['Cart', 'adds']);
    spec([fresh]);
    const { status, last, ran } = attempts(fresh, ['passed', 'failed', 'failed']);
    expect(ran).toBe(3);
    expect(status).toMatchObject({
      outerStatus: 'passed',
      probara: {
        attempts: [
          { passed: true },
          { passed: false, message: 'no' },
          { passed: false, message: 'no' },
        ],
      },
    });
    // Cypress reports a pass only of a test in that state.
    expect(last.state).toBe('passed');
  });

  it('fails when none did, and with failOnFlaky when one failed', () => {
    const [never, once] = [test(['never']), test(['once'])];
    spec([never]);
    expect(attempts(never, ['failed', 'failed', 'failed']).status?.outerStatus).toBe('failed');
    spec([once], { ...PLAN, failOnFlaky: true });
    const { status, last } = attempts(once, ['failed', 'passed', 'passed']);
    expect(status?.outerStatus).toBe('failed');
    expect(last.forceState).toBe('passed');
  });

  it('is left to Cypress when it is slow, shares its name, or said while it ran that it is not new', () => {
    const [slow, first, second] = [test(['slow']), test(['twice']), test(['twice'])];
    const { browser } = spec([slow, first, second]);
    expect(attempts(slow, ['passed'], 6000).status).toBe(NATIVE);
    expect(attempts(first, ['passed']).status).toBe(NATIVE);
    expect(attempts(second, ['passed']).status).toBe(NATIVE);
    // Asked once, however many tests ran.
    expect(browser.sent).toHaveLength(1);

    expect(whenTold({ type: 'id', value: ['SHOP-1'] }).status).toBe(NATIVE);
    expect(whenTold({ type: 'noRepeat' }).status).toBe(NATIVE);
    expect(whenTold({ type: 'id', value: ['SHOP-2'] }, ['passed', 'passed', 'passed']).ran).toBe(3);
  });

  /** Runs a new test that says `message` of itself. */
  function whenTold(message: MetadataMessage, outcomes: ('passed' | 'failed')[] = ['passed']) {
    const linked = test(['Cart', 'linked']);
    const other = fakeBrowser({ answer: () => ({ isNew: [true], plan: PLAN }) });
    const cypress = other.context.cypress();
    if (cypress === undefined) throw new Error('no Cypress');
    cypress.mocha = {
      getRootSuite: () => ({
        eachTest: (each) => {
          each(linked);
        },
      }),
    };
    const repeats = installNewTests(other.context, () => undefined);
    other.beforeEach(['Cart', 'linked']);
    other.flush();
    repeats.told(message);
    return attempts(linked, outcomes);
  }

  it('runs once in a Cypress that asks nothing, and one warning says so', () => {
    const { warnings } = spec([test(['old'], { calculateTestStatus: undefined as never })]);
    expect(warnings).toEqual([REPEATS_UNSUPPORTED]);
  });
});
