/**
 * Repeating the tests a project does not know yet, to find a flaky one before it reaches the main
 * branch. The project decides (off by default); core reads its answer once per run, and each adapter
 * repeats with what its framework offers. Every doubt means no repeat: a run is never made longer,
 * or its tests less trusted, by a list that could not be read.
 */
import { resolveConfig, type ProbaraOptions } from './config.js';
import { ForkCredentialError } from './fork-credential.js';
import { redact } from './logger.js';
import {
  createRepeatRules,
  type RepeatPlan,
  type RepeatRules,
  type TestLinks,
} from './repeat-rules.js';
import { fanOutByCase, toReportEntry, type TestResultInput } from './result.js';
import { loggerOf, messageOf, secretsOf, type RuntimeOptions } from './runtime.js';
import { policyClientOf, readKnownTests, readStabilityPolicy } from './stability-policy.js';

/** What identifies a test: the fields of its result that do not depend on how it ended. */
export type RepeatableTest = Pick<
  TestResultInput,
  'identity' | 'automationKey' | 'caseDisplayId' | 'caseDisplayIds'
> & {
  /** The test asks to run once, new or not. */
  noRepeat?: boolean;
};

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
    if (!config.repeatNewTests) return undefined;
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
        projectId: config.projectId,
        // Without it a test linked to no case never becomes known: it would repeat in every run.
        createsCases: config.createMissingCases,
        knownKeys: known.flatMap((test) => test.automationKey ?? []),
        knownCases: [...new Set(known.map((test) => test.caseDisplayId))],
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
export interface NewTestRepeater extends Omit<RepeatRules, 'isNew'> {
  /** Whether `test` never ran in the project, by its key and its cases, and may be repeated. */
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
      if (test.noRepeat === true) return false;
      try {
        return fanOutByCase({ ...test, status: 'passed' }, []).every((copy) => {
          const { automationKey, caseDisplayId } = toReportEntry(copy, context).entry;
          const links: TestLinks = {
            automationKey,
            ...(caseDisplayId === undefined ? {} : { caseDisplayIds: [caseDisplayId] }),
          };
          return rules.isNew(links);
        });
      } catch {
        return false;
      }
    },
  };
}
