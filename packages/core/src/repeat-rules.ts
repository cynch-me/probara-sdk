/**
 * What a {@link RepeatPlan} says of a run: which tests the project knows, and how often to repeat a
 * test it does not. Without the modules that read the plan, so the helpers an adapter loads inside
 * the test process can use it (`@probara/core/metadata`).
 */
import { parseCaseDisplayId } from './case-ids.js';
import { readMetadataMessages } from './metadata.js';

/** How to repeat the new tests of a run. Plain JSON: it travels to the workers of a framework. */
export interface RepeatPlan {
  /** The project whose tests are known: a test linked to a case of another is never new. */
  projectId: string;
  /** Whether the run creates cases; when it does not, only a test linked to a case can be new. */
  createsCases: boolean;
  /** The automation keys of the tests with results. */
  knownKeys: string[];
  /** The case ids (`SHOP-12`) of the tests with results. */
  knownCases: string[];
  /** Whether a new test that both passed and failed fails the run; otherwise one pass is enough. */
  failOnFlaky: boolean;
  /** How many times to repeat a test whose first attempt took less than `underMs`. */
  steps: { underMs: number; repeats: number }[];
  /** Nothing repeats when more than `faultyMinTests` and `faultyPercent` % of the tests are new. */
  faultyMinTests: number;
  faultyPercent: number;
}

/** What links a test to the project: its automation key and the cases it declares. */
export interface TestLinks {
  automationKey?: string | undefined;
  caseDisplayIds?: readonly string[];
}

/** Reads a {@link RepeatPlan}. */
export interface RepeatRules {
  readonly failOnFlaky: boolean;
  /** Whether a test never ran in the project, by its key and by every case it links to. */
  isNew(links: TestLinks): boolean;
  /**
   * Whether a test taken for new still is after what it said of itself while it ran, as metadata
   * messages: not when it linked to a case that already ran, nor after `probara.noRepeat()`.
   */
  staysNew(messages: readonly unknown[]): boolean;
  /** How many more times to run a new test whose first attempt took `durationMs`. */
  repeatsAfter(durationMs: number): number;
  /** The most a test may be repeated, for a framework that must be told before the first attempt. */
  readonly maxRepeats: number;
  /** Whether so many tests look new that the list is not to be trusted: nothing repeats then. */
  tooManyNew(newTests: number, tests: number): boolean;
}

export function createRepeatRules(plan: RepeatPlan): RepeatRules {
  const keys = new Set(plan.knownKeys);
  const cases = new Set(plan.knownCases.map((id) => id.toUpperCase()));
  const project = plan.projectId.toUpperCase();
  const steps = [...plan.steps].sort((left, right) => left.underMs - right.underMs);

  /** Whether `id` is a case of the project without results; a malformed id is not. */
  function isNewCase(id: string): boolean {
    const given = id.trim().toUpperCase();
    return parseCaseDisplayId(given)?.projectCode === project && !cases.has(given);
  }

  return {
    failOnFlaky: plan.failOnFlaky,
    maxRepeats: Math.max(0, ...steps.map((step) => step.repeats)),
    isNew({ automationKey, caseDisplayIds = [] }) {
      if (automationKey !== undefined && keys.has(automationKey)) return false;
      return caseDisplayIds.length === 0
        ? plan.createsCases && automationKey !== undefined
        : caseDisplayIds.every(isNewCase);
    },
    staysNew(messages) {
      const { metadata } = readMetadataMessages(messages);
      return !metadata.noRepeat && metadata.ids.every(isNewCase);
    },
    repeatsAfter: (durationMs) => steps.find((step) => durationMs < step.underMs)?.repeats ?? 0,
    tooManyNew: (newTests, tests) =>
      newTests > plan.faultyMinTests && newTests * 100 > plan.faultyPercent * tests,
  };
}
