import { afterEach, beforeEach, inject, type TestContext } from 'vitest';
import { isRecord } from './parameters.js';
import { capturesOf, type PlanSettings } from './plan.js';
import {
  type ComposedStory,
  factsOf,
  openSlot,
  take,
  takeFailure,
  watchPage,
} from './story-capture.js';
import { SETTINGS_KEY } from './vitest-settings.js';

/** Every mode renders the story again, so a story with many of them outlives the timeout of a hook. */
const CAPTURE_TIMEOUT_MS = 300_000;

const settings: PlanSettings = { root: 'body', ...inject(SETTINGS_KEY) };

function composedOf(context: TestContext): ComposedStory | undefined {
  const story: unknown = Reflect.get(context, 'story');
  const composed =
    typeof story === 'function' || isRecord(story)
      ? (story as unknown as ComposedStory)
      : undefined;
  return typeof composed?.run === 'function' ? composed : undefined;
}

/** The file of the component, relative to the project: its whole path is of this machine. */
function componentFileOf({ task }: TestContext): string | undefined {
  const file: unknown = Reflect.get(task.meta, 'componentPath');
  if (typeof file !== 'string') return undefined;
  const { filepath, name } = task.file;
  const root = filepath.endsWith(name) ? filepath.slice(0, -name.length) : '';
  return root !== '' && file.startsWith(root) ? file.slice(root.length) : file.replace(/^\.\//, '');
}

openSlot(settings);

beforeEach(watchPage);

afterEach(async (context) => {
  const story = composedOf(context);
  if (story === undefined) return;
  const facts = factsOf(story, {
    name: context.task.name,
    play: story.play !== undefined,
    componentFile: componentFileOf(context),
  });
  if (context.task.result?.state === 'fail') {
    await takeFailure(facts, settings);
    return;
  }
  try {
    for (const capture of capturesOf(facts, settings)) await take(story, capture);
  } catch (error) {
    await takeFailure(facts, settings);
    throw error;
  }
}, CAPTURE_TIMEOUT_MS);
