import type { ManualOptions } from './plan.js';

/** The slot on `globalThis` of the page that a capture run fills before the stories render. */
export const CAPTURE_SLOT = '__PROBARA_STORYBOOK_CAPTURE__';

/** The context Storybook gives a play function, as far as a capture reads it. */
export interface ProbaraStoryContext {
  id: string;
  title?: string;
  name?: string;
  tags?: readonly string[];
  globals?: Record<string, unknown>;
  parameters?: Record<string, unknown>;
  canvasElement?: HTMLElement;
}

/** What a capture run gives the stories. */
export interface CaptureSlot {
  /** Takes the screenshot a play function asks for. */
  snap(context: ProbaraStoryContext, name: string, options: ManualOptions): Promise<void>;
}

export function captureSlot(): CaptureSlot | undefined {
  const slot: unknown = Reflect.get(globalThis, CAPTURE_SLOT);
  return typeof slot === 'object' && slot !== null ? (slot as CaptureSlot) : undefined;
}
