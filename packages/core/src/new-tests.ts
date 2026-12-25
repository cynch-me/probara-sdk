/**
 * Repeating the tests a project does not know yet, to find a flaky one before it reaches the main
 * branch. The project decides (off by default); core reads its answer once per run, and each adapter
 * repeats with what its framework offers. Every doubt means no repeat: a run is never made longer,
 * or its tests less trusted, by a list that could not be read.
 */
import { resolveConfig, type ProbaraOptions } from './config.js';
import { redact } from './logger.js';
import { fanOutByCase, toReportEntry, type TestResultInput } from './result.js';
import { loggerOf, messageOf, secretsOf, type RuntimeOptions } from './runtime.js';
import { policyClientOf, readKnownTests, readStabilityPolicy } from './stability-policy.js';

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

/** What identifies a test: the fields of its result that do not depend on how it ended. */
export type RepeatableTest = Pick<
  TestResultInput,
  'identity' | 'automationKey' | 'caseDisplayId' | 'caseDisplayIds'
>;

/**
 * The plan of a run, read from Probara; `undefined` when nothing is to be repeated: reporting is
 * off, the project or `repeatNewTests` does not ask for it, the project knows no test yet (every
 * one would be new), or Probara did not answer, which is the only case that warns. Never rejects.
 */
export async function loadRepeatPlan(
  options: ProbaraOptions & RuntimeOptions,
): Promise<RepeatPlan | undefined> {
  const env = options.env ?? process.env;
  try {
    const resolution = resolveConfig(options, env);
    if (!resolution.ok) return undefined;
    const { config } = resolution;
    const logger = loggerOf(resolution, options, env);
    // A run that creates no case never makes a new test known: it would repeat it every time.
    if (!config.repeatNewTests || !config.createMissingCases) return undefined;
    try {
      const policy = await readStabilityPolicy(
        policyClientOf(config, options, logger),
        config.projectId,
        config,
      );
      const { enabled, failOnFlaky, steps, faultyMinTests, faultyPercent } = policy.repeatNewTests;
      if (!enabled) return undefined;
      const known = await readKnownTests(policyClientOf(config, options, logger), config.projectId);
      if (known.length === 0) {
        logger.info(`${config.projectId} knows no test yet: new tests are not repeated`);
        return undefined;
      }
      return {
        knownKeys: known.flatMap((test) => test.automationKey ?? []),
        failOnFlaky,
        steps: steps.map(({ underMs, repeats }) => ({ underMs, repeats })),
        faultyMinTests,
        faultyPercent,
      };
    } catch (error) {
      logger.warn(
        `Could not read the known tests of ${config.projectId}, so new tests are not repeated: ${redact(messageOf(error), [config.apiToken])}`,
      );
      return undefined;
    }
  } catch (error) {
    options.logger?.debug(redact(messageOf(error), secretsOf(options, env)));
    return undefined;
  }
}

/** Reads a {@link RepeatPlan}. */
export interface NewTestRepeater {
  readonly failOnFlaky: boolean;
  /** Whether the project does not know `test`: it links to no case, and its key is of none. */
  isNew(test: RepeatableTest): boolean;
  /** How many more times to run a new test whose first attempt took `durationMs`. */
  repeatsAfter(durationMs: number): number;
  /** The most a test may be repeated, for a framework that must be told before the first attempt. */
  readonly maxRepeats: number;
  /** Whether so many tests look new that the list is not to be trusted: nothing repeats then. */
  tooManyNew(newTests: number, tests: number): boolean;
}

export function createNewTestRepeater(
  plan: RepeatPlan,
  context: { rootDir?: string } = {},
): NewTestRepeater {
  const keys = new Set(plan.knownKeys);
  const steps = [...plan.steps].sort((left, right) => left.underMs - right.underMs);
  return {
    failOnFlaky: plan.failOnFlaky,
    maxRepeats: Math.max(0, ...steps.map((step) => step.repeats)),
    isNew(test) {
      try {
        // A linked case is one the project has: only a test without any can be new.
        return fanOutByCase({ ...test, status: 'passed' }, []).every((copy) => {
          const { entry } = toReportEntry(copy, context);
          return (
            entry.caseDisplayId === undefined &&
            entry.automationKey !== undefined &&
            !keys.has(entry.automationKey)
          );
        });
      } catch {
        return false;
      }
    },
    repeatsAfter: (durationMs) => steps.find((step) => durationMs < step.underMs)?.repeats ?? 0,
    tooManyNew: (newTests, tests) =>
      newTests > plan.faultyMinTests && newTests * 100 > plan.faultyPercent * tests,
  };
}
