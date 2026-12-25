/**
 * What a {@link RepeatPlan} says of a run: which keys the project knows, and how often to repeat a
 * test it does not. Without the modules that read the plan, so the helpers an adapter loads inside
 * the test process can use it (`@probara/core/metadata`).
 */

/** How to repeat the new tests of a run. Plain JSON: it travels to the workers of a framework. */
export interface RepeatPlan {
  /** The automation keys the project knows. */
  knownKeys: string[];
  /** Whether a new test that both passed and failed fails the run; otherwise one pass is enough. */
  failOnFlaky: boolean;
  /** How many times to repeat a test whose first attempt took less than `underMs`. */
  steps: { underMs: number; repeats: number }[];
  /** Nothing repeats when more than `faultyMinTests` and `faultyPercent` % of the tests are new. */
  faultyMinTests: number;
  faultyPercent: number;
}

/** Reads a {@link RepeatPlan}. */
export interface RepeatRules {
  readonly failOnFlaky: boolean;
  /** Whether a case of the project has the automation key `key`. */
  knows(key: string): boolean;
  /** How many more times to run a new test whose first attempt took `durationMs`. */
  repeatsAfter(durationMs: number): number;
  /** The most a test may be repeated, for a framework that must be told before the first attempt. */
  readonly maxRepeats: number;
  /** Whether so many tests look new that the list is not to be trusted: nothing repeats then. */
  tooManyNew(newTests: number, tests: number): boolean;
}

export function createRepeatRules(plan: RepeatPlan): RepeatRules {
  const keys = new Set(plan.knownKeys);
  const steps = [...plan.steps].sort((left, right) => left.underMs - right.underMs);
  return {
    failOnFlaky: plan.failOnFlaky,
    maxRepeats: Math.max(0, ...steps.map((step) => step.repeats)),
    knows: (key) => keys.has(key),
    repeatsAfter: (durationMs) => steps.find((step) => durationMs < step.underMs)?.repeats ?? 0,
    tooManyNew: (newTests, tests) =>
      newTests > plan.faultyMinTests && newTests * 100 > plan.faultyPercent * tests,
  };
}
