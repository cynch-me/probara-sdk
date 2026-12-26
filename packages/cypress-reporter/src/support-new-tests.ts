/**
 * Repeating the tests Probara does not know yet, from the browser: Cypress decides after each
 * attempt of a test whether another one follows (`calculateTestStatus`, which its own retries go
 * through since 13), and a new test answers that question by the rules of the project. Every
 * repeat is therefore an attempt of the same test to Cypress, with its hooks, and Cypress itself
 * counts the test as passed or failed.
 *
 * Whatever is missing (the method, the answer of the plugin) leaves the test to Cypress.
 */
import { createRepeatRules, type MetadataMessage, type RepeatRules } from '@probara/core/browser';
import {
  newTestsAnswerOf,
  type RepeatedAttempt,
  type RepeatMark,
  type RepeatsAnswer,
} from './browser-message.js';
import type { SupportContext } from './support-api.js';

/** What Cypress asks a test after each attempt, and in the hooks around it. */
export interface CypressTestStatus {
  strategy?: unknown;
  shouldAttemptsContinue: boolean;
  attempts: number;
  outerStatus?: 'passed' | 'failed' | undefined;
  /** Ours: Cypress hands the whole answer to the reporter with the test. */
  probara?: RepeatMark;
}

/** What is read, and set, of a Mocha test of the runner. */
export interface RunnerTest {
  titlePath(): string[];
  isPending?(): boolean;
  clone(): RunnerTest;
  skip?: () => void;
  currentRetry(): number;
  calculateTestStatus?: () => CypressTestStatus;
  state?: string | undefined;
  err?: { message?: string; stack?: string } | undefined;
  duration?: number | undefined;
  wallClockStartedAt?: string | Date | undefined;
  prevAttempts?: RunnerTest[] | undefined;
  /** Set once the body of the attempt ran: not yet when a `beforeEach` failed. */
  hasAttemptPassed?: boolean | undefined;
  final?: boolean;
  forceState?: 'passed' | undefined;
  _retries?: number;
  /** Cypress sets it once an `afterEach` failed an attempt that another one follows. */
  _retriedFromAfterEachHook?: boolean;
  _cypressTestStatusInfo?: CypressTestStatus | undefined;
}

/** The root suite of the spec, as `Cypress.mocha.getRootSuite()` answers it. */
export interface RunnerSuite {
  eachTest(callback: (test: RunnerTest) => void): void;
}

export const REPEATS_UNSUPPORTED =
  'This version of Cypress gives no way to repeat a test: new tests run once';

const SKIPPED_REPEAT = 'The test skipped itself when it was repeated';

export interface NewTestRepeats {
  /** What the test that runs says of itself: it may not be new, or not want to be repeated. */
  told(message: MetadataMessage): void;
}

/** Asks the plugin, once per spec, which of its tests are new, and repeats those. */
export function installNewTests(
  context: SupportContext,
  warn: (message: string) => void,
): NewTestRepeats {
  /** What each test said of itself, by its titles. */
  const told = new Map<string, MetadataMessage[]>();
  const hooks = context.hooks();
  let asked = false;
  // A `beforeEach`, not a `before`: a visit to another origin loads the spec again in the middle
  // of a test, and Cypress does not run the `before` hooks it already ran.
  hooks?.beforeEach(() => {
    if (asked) return;
    asked = true;
    try {
      const cypress = context.cypress();
      const root = cypress?.mocha?.getRootSuite();
      const chain = context.cy();
      if (cypress === undefined || root === undefined || typeof chain?.task !== 'function') return;
      const tests = testsOf(root);
      const [first] = tests;
      if (first === undefined) return;
      const supported = typeof first.calculateTestStatus === 'function';
      const file = cypress.spec.relative;
      const titles = tests.map((test) => test.titlePath());
      chain.task('probara', { kind: 'new-tests', file, tests: titles }, { log: false }).then(
        (given) => {
          const answer = newTestsAnswerOf(given);
          if (answer === undefined) return;
          if (!supported) {
            warn(REPEATS_UNSUPPORTED);
            return;
          }
          const rules = createRepeatRules({ ...answer.plan, knownKeys: [] });
          for (const test of newTestsOf(tests, answer)) {
            repeat(test, {
              rules,
              // A test that shares its page with the others is a step of them, not a test to repeat.
              alone: () => cypress.config?.('testIsolation') !== false,
              staysNew: () => rules.staysNew(told.get(keyOf(test)) ?? []),
              afterEachError: () => afterEachErrorOf(context.cy()?.state?.('runnable')),
            });
          }
        },
        { log: false },
      );
    } catch {
      // The tests run once, as without this.
    }
  });
  return {
    told: (message) => {
      const titlePath = context.cypress()?.currentTest?.titlePath;
      if (titlePath === undefined) return;
      const key = JSON.stringify(titlePath);
      told.set(key, [...(told.get(key) ?? []), message]);
    },
  };
}

function testsOf(root: RunnerSuite): RunnerTest[] {
  const tests: RunnerTest[] = [];
  root.eachTest((test) => {
    if (test.isPending?.() !== true) tests.push(test);
  });
  return tests;
}

function keyOf(test: RunnerTest): string {
  return JSON.stringify(test.titlePath());
}

/** The new tests of the spec. Two tests of one name are one test to Probara: neither repeats. */
function newTestsOf(tests: readonly RunnerTest[], { isNew }: RepeatsAnswer): RunnerTest[] {
  const named = new Map<string, number>();
  for (const test of tests) named.set(keyOf(test), (named.get(keyOf(test)) ?? 0) + 1);
  return tests.filter((test, index) => isNew[index] === true && named.get(keyOf(test)) === 1);
}

interface RepeatTerms {
  rules: RepeatRules;
  alone: () => boolean;
  staysNew: () => boolean;
  /** What the `afterEach` that is ending failed with. */
  afterEachError: () => RunnerTest['err'];
}

/** The error of `runnable` when it is an `afterEach`. */
function afterEachErrorOf(runnable: unknown): RunnerTest['err'] {
  const { type, title, err } = (runnable ?? {}) as {
    type?: unknown;
    title?: unknown;
    err?: RunnerTest['err'];
  };
  return type === 'hook' && String(title).startsWith('"after each"') ? err : undefined;
}

/** Makes `test`, and each attempt cloned from it, answer Cypress by the rules of the project. */
function repeat(test: RunnerTest, terms: RepeatTerms): void {
  const native = test.calculateTestStatus?.bind(test);
  if (native === undefined) return;
  const clone = test.clone.bind(test);
  test.clone = () => {
    const next = clone();
    // Cypress takes a test whose last attempt skips itself for a skipped one, and forgets that an
    // attempt before it failed: a repeat that skips itself is no pass.
    next.skip = () => {
      throw new Error(SKIPPED_REPEAT);
    };
    repeat(next, terms);
    return next;
  };
  test.calculateTestStatus = () => statusOf(test, terms) ?? native();
}

/** What a repeated test answers now; `undefined` when Cypress decides. */
function statusOf(
  test: RunnerTest,
  { rules, alone, staysNew, afterEachError }: RepeatTerms,
): CypressTestStatus | undefined {
  // The hooks ask in the middle of an attempt too.
  if (test.state !== 'passed' && test.state !== 'failed') return undefined;
  if (!staysNew() || !alone()) return undefined;
  const previous = test.prevAttempts ?? [];
  const repeats = rules.repeatsAfter(durationOf(previous[0] ?? test));
  if (repeats === 0) return undefined;

  const done = test.currentRetry() + 1;
  const attempts = [...previous, test].map(attemptOf);
  const passed = attempts.some((attempt) => attempt.passed);
  // A `beforeEach` that fails in the last attempt would end its suite: with an attempt that
  // passed, it fails this attempt only, and Cypress asks again when the attempt is over.
  const inBeforeEach = test.hasAttemptPassed === undefined && passed;
  if (done <= repeats || inBeforeEach) {
    test.final = false;
    test._retries = Math.max(test._retries ?? 0, done);
    const status = { shouldAttemptsContinue: true, attempts: done, probara: { attempts } };
    test._cypressTestStatusInfo = status;
    return status;
  }

  const hookError = test.state === 'failed' ? afterEachError() : undefined;
  if (hookError !== undefined && passed && !rules.failOnFlaky) {
    return keepPassed(test, done, [...previous.map(attemptOf), failedWith(hookError)], hookError);
  }

  const outerStatus =
    passed && !(rules.failOnFlaky && attempts.some((attempt) => !attempt.passed))
      ? 'passed'
      : 'failed';
  test.final = true;
  // Cypress says a test passed only when its last attempt did, and fails one whose last attempt
  // passed only when told to keep that attempt.
  if (outerStatus === 'passed') test.state = 'passed';
  else if (test.state === 'passed') test.forceState = 'passed';
  return { shouldAttemptsContinue: false, attempts: done, outerStatus, probara: { attempts } };
}

/**
 * An `afterEach` that fails in the last attempt fails its suite in Cypress. With an earlier attempt
 * that passed it fails this attempt only, as in the other frameworks: Cypress lets the hook go when
 * it believes that the next attempt is queued already, and the test is given its end back after that.
 */
function keepPassed(
  test: RunnerTest,
  done: number,
  attempts: RepeatedAttempt[],
  error: NonNullable<RunnerTest['err']>,
): CypressTestStatus {
  test._retriedFromAfterEachHook = true;
  const ended: CypressTestStatus = {
    shouldAttemptsContinue: false,
    attempts: done,
    outerStatus: 'passed',
    probara: { attempts },
  };
  void Promise.resolve().then(() => {
    test.final = true;
    test.state = 'passed';
    test.err = error;
    test._cypressTestStatusInfo = ended;
  });
  return { ...ended, shouldAttemptsContinue: true };
}

/** How an attempt ended. One Cypress was told had passed still holds the error it failed with. */
function attemptOf({ state, err }: RunnerTest): RepeatedAttempt {
  if (state === 'passed' && err === undefined) return { passed: true };
  return failedWith(err);
}

function failedWith(err: RunnerTest['err']): RepeatedAttempt {
  return {
    passed: false,
    message: err?.message ?? 'The attempt failed',
    ...(typeof err?.stack === 'string' ? { stack: err.stack } : {}),
  };
}

function durationOf({ duration, wallClockStartedAt }: RunnerTest): number {
  if (typeof duration === 'number' && Number.isFinite(duration)) return duration;
  const started = wallClockStartedAt === undefined ? NaN : new Date(wallClockStartedAt).getTime();
  return Number.isNaN(started) ? 0 : Date.now() - started;
}
