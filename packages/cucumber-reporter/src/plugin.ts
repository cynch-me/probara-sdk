/**
 * The Cucumber plugin that repeats the scenarios the project does not know (`repeatNewTests`), for
 * `plugin: ['@probara/cucumber-reporter/plugin']`. Cucumber decides what runs before anything does, so
 * the times are not worked out from the first attempt: they are the ones of a scenario that takes as
 * long as its steps may, at Cucumber's default timeout of five seconds each. It never throws into
 * Cucumber: when Probara cannot say which scenarios it knows, each runs once.
 */
import { createNewTestRepeater, loadRepeatPlan } from '@probara/core';
import { repeatChannel } from './repeats.js';
import { toAttempt, type CucumberGherkinDocument, type CucumberPickle } from './translate.js';

/** The tag of a scenario, a rule or a feature that is never repeated. */
const NO_REPEAT_TAG = '@probara_no_repeat';

/** How long Cucumber lets a step run unless the project says otherwise. */
const STEP_TIMEOUT_MS = 5000;

interface OrderedPickle {
  pickle: CucumberPickle;
  gherkinDocument: CucumberGherkinDocument;
}

interface PluginContext {
  operation: string;
  transform: (
    event: 'pickles:order',
    handler: (pickles: readonly OrderedPickle[]) => Promise<readonly OrderedPickle[]>,
  ) => void;
  logger: { warn(message: string): void };
}

async function withRepeats(
  pickles: readonly OrderedPickle[],
  warn: (message: string) => void,
): Promise<readonly OrderedPickle[]> {
  const channel = repeatChannel();
  const { core, cwd = process.cwd(), rootDir = cwd } = channel;
  if (core === undefined) {
    warn(
      '[probara] New scenarios are not repeated: the formatter @probara/cucumber-reporter is off',
    );
    return pickles;
  }
  const plan = await loadRepeatPlan(core);
  if (plan === undefined) return pickles;
  const repeater = createNewTestRepeater(plan, { rootDir });
  const isNew = ({ pickle, gherkinDocument }: OrderedPickle): boolean => {
    if (pickle.tags?.some(({ name }) => name === NO_REPEAT_TAG) === true) return false;
    const { input } = toAttempt(
      {
        attempt: 0,
        willBeRetried: false,
        gherkinDocument,
        pickle,
        testCase: { testSteps: [] },
        stepResults: {},
        stepAttachments: {},
      },
      { cwd, rootDir },
    );
    return input !== undefined && repeater.isNew(input);
  };
  const fresh = new Set(pickles.filter(isNew));
  if (fresh.size === 0 || repeater.tooManyNew(fresh.size, pickles.length)) return pickles;
  const repeated = new Set<string>();
  const ordered = pickles.flatMap((item) => {
    if (!fresh.has(item)) return [item];
    const repeats = repeater.repeatsAfter(item.pickle.steps.length * STEP_TIMEOUT_MS);
    if (repeats > 0) repeated.add(item.pickle.id);
    return Array.from({ length: repeats + 1 }, () => item);
  });
  channel.repeated = { pickles: repeated, failOnFlaky: repeater.failOnFlaky };
  return ordered;
}

export default {
  type: 'plugin' as const,
  coordinator({ operation, transform, logger }: PluginContext): void {
    if (operation !== 'runCucumber') return;
    const warn = (message: string): void => {
      logger.warn(message);
    };
    transform('pickles:order', async (pickles) => {
      try {
        return await withRepeats(pickles, warn);
      } catch (error) {
        warn(
          `[probara] New scenarios are not repeated: ${error instanceof Error ? error.message : String(error)}`,
        );
        return pickles;
      }
    });
  },
};
