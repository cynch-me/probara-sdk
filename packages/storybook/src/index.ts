/**
 * What a preview, a story or a component imports: no Node module and no test framework, since Storybook loads it too.
 */
import { captureSlot, type ProbaraStoryContext } from './capture-slot.js';
import type { ManualOptions } from './plan.js';

export type { ProbaraStoryContext } from './capture-slot.js';
export type {
  ProbaraCaptureOptions,
  ProbaraFitToContent,
  ProbaraStoryHook,
  ProbaraStoryHookContext,
  ProbaraStoryMode,
  ProbaraStoryParameters,
} from './parameters.js';
export type { ManualOptions as ProbaraStorySnapOptions } from './plan.js';

/**
 * Whether the story renders for a Probara Snap run: `true` while the Vitest plugin or the test runner captures the
 * stories, `false` everywhere else, such as in Storybook itself. For what must differ in a screenshot: a random value, live
 * data, an animation of a library. Call it while the story renders, not when a module loads.
 */
export function isProbaraSnap(): boolean {
  return captureSlot() !== undefined;
}

/**
 * Takes a screenshot in the middle of a play function: `await probaraSnap(context, 'menu open')`. It is named
 * `<story id>/<name>`, and the mode when the story has modes. It does nothing when no Probara Snap run captures the story,
 * so the play function works in Storybook too.
 *
 * @param context - What Storybook gives the play function.
 * @throws on a name already used in the story, an invalid option and a page that does not settle.
 */
export async function probaraSnap(
  context: ProbaraStoryContext,
  name: string,
  options: ManualOptions = {},
): Promise<void> {
  await captureSlot()?.snap(context, name, options);
}
