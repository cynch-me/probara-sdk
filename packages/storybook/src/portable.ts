/**
 * For the tests that compose their stories themselves (`composeStories`) in the browser mode of Vitest, without the
 * Storybook addon. Importing it also turns on the screenshots the play functions ask for.
 */
import type { ProbaraStoryContext } from './capture-slot.js';
import { capturesOf, type PlanSettings } from './plan.js';
import { clearMode, factsOf, openSlot, take } from './story-capture.js';
import { openChannel } from './story-channel.js';

export type { ProbaraStoryContext } from './capture-slot.js';

/** A story as `composeStories` and `composeStory` give it. */
export interface ProbaraComposedStory extends ProbaraStoryContext {
  play?: unknown;
  storyName?: string;
  run(context?: object): Promise<unknown>;
}

/** Options of {@link probaraStorySnap}. */
export interface ProbaraStorySnapSettings {
  /** The title of the component, which a composed story does not hold: `meta.title`. */
  title?: string | undefined;
}

const settings: PlanSettings = { root: 'body' };
openChannel();
openSlot(settings);

/**
 * Takes the screenshots of a composed story, once the test ran it: named, prepared and compared as its `probara`
 * parameters say, the same way the plugin does. A story with `modes` is rendered again in each one, and its last render is
 * then taken off the page.
 *
 * @throws on an invalid parameter and a page that does not settle.
 */
export async function probaraStorySnap(
  story: ProbaraComposedStory,
  { title }: ProbaraStorySnapSettings = {},
): Promise<void> {
  const facts = factsOf(story, {
    play: story.play !== undefined,
    ...(title === undefined ? {} : { title }),
  });
  try {
    for (const capture of capturesOf(facts, settings)) await take(story, capture);
  } finally {
    clearMode();
  }
}
