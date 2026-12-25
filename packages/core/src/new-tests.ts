/**
 * Repeating the tests a project does not know yet, to find a flaky one before it reaches the main
 * branch. The project decides (off by default); core reads its answer once per run, and each adapter
 * repeats with what its framework offers. Every doubt means no repeat: a run is never made longer,
 * or its tests less trusted, by a list that could not be read.
 */
import { resolveConfig, type ProbaraOptions } from './config.js';
import { ForkCredentialError } from './fork-credential.js';
import { redact } from './logger.js';
import { createRepeatRules, type RepeatPlan, type RepeatRules } from './repeat-rules.js';
import { fanOutByCase, toReportEntry, type TestResultInput } from './result.js';
import { loggerOf, messageOf, secretsOf, type RuntimeOptions } from './runtime.js';
import { policyClientOf, readKnownTests, readStabilityPolicy } from './stability-policy.js';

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
    const resolution = resolveConfig(options, env, { forkReports: true });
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
      // A refused credential was already logged.
      logger[error instanceof ForkCredentialError ? 'debug' : 'warn'](
        `Could not read the known tests of ${config.projectId}, so new tests are not repeated: ${redact(messageOf(error), [config.apiToken])}`,
      );
      return undefined;
    }
  } catch (error) {
    options.logger?.debug(redact(messageOf(error), secretsOf(options, env)));
    return undefined;
  }
}

/** Reads a {@link RepeatPlan} for tests as results identify them. */
export interface NewTestRepeater extends RepeatRules {
  /** Whether the project does not know `test`: it links to no case, and its key is of none. */
  isNew(test: RepeatableTest): boolean;
}

export function createNewTestRepeater(
  plan: RepeatPlan,
  context: { rootDir?: string } = {},
): NewTestRepeater {
  const rules = createRepeatRules(plan);
  return {
    ...rules,
    isNew(test) {
      try {
        // A linked case is one the project has: only a test without any can be new.
        return fanOutByCase({ ...test, status: 'passed' }, []).every((copy) => {
          const { entry } = toReportEntry(copy, context);
          return (
            entry.caseDisplayId === undefined &&
            entry.automationKey !== undefined &&
            !rules.knows(entry.automationKey)
          );
        });
      } catch {
        return false;
      }
    },
  };
}
