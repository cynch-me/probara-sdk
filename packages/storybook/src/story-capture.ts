import { probaraSnap, type ProbaraSnapOptions } from '@probara/vitest-reporter/browser';
import type { SnapSize } from '@probara/core/browser';
import { storyNameFromExport } from 'storybook/internal/csf';
import { addons } from 'storybook/preview-api';
import { commands, page } from 'vitest/browser';
import { CAPTURE_SLOT, type CaptureSlot, type ProbaraStoryContext } from './capture-slot.js';
import { MEDIA_COMMAND } from './media-command.js';
import { mediaNow } from './media-now.js';
import {
  isRecord,
  type MediaRequest,
  type ProbaraStoryHook,
  type ProbaraStoryHookContext,
} from './parameters.js';
import {
  failureCaptureOf,
  manualCaptureOf,
  type PlanSettings,
  type StoryCapture,
  STORYBOOK_MARKUP,
  type StoryFacts,
} from './plan.js';

/** The element a story renders in, as in Storybook: the addons look for it. */
const ROOT_ID = 'storybook-root';

/** A story as Storybook composes it for a test: its addon, or `composeStories`. */
export interface ComposedStory extends ProbaraStoryContext {
  play?: unknown;
  /** The name of its export: what `name` says is of the function that renders it. */
  storyName?: string;
  run(context: { globals: Record<string, unknown>; canvasElement: HTMLElement }): Promise<unknown>;
}

/** The mode the story is rendered in now. */
let current: string | undefined;
let modeRoot: HTMLElement | undefined;

export function factsOf(
  story: ProbaraStoryContext & Pick<ComposedStory, 'storyName'>,
  more: Partial<StoryFacts> = {},
): StoryFacts {
  const { id, title, tags, globals, parameters, storyName } = story;
  const name = storyName === undefined ? story.name : nameOfExport(storyName);
  return { id, title, name, tags, globals: globals ?? {}, parameters: parameters ?? {}, ...more };
}

/** `OpenMenu` as Storybook shows it, `Open Menu`; a name that is no export stays as it is. */
function nameOfExport(name: string): string {
  return /\s/.test(name) ? name : storyNameFromExport(name);
}

function hookOf(
  { parameters }: ProbaraStoryContext,
  mode: string | undefined,
  hook: 'before' | 'after',
): ProbaraStoryHook | undefined {
  const own = isRecord(parameters?.probara) ? parameters.probara : {};
  const modes = isRecord(own.modes) ? own.modes : {};
  const entry = mode === undefined ? undefined : modes[mode];
  const ofMode = isRecord(entry) && isRecord(entry.probara) ? entry.probara[hook] : undefined;
  const found = ofMode ?? own[hook];
  return typeof found === 'function' ? (found as ProbaraStoryHook) : undefined;
}

/** Tells the addons that the story rendered: some of them change it only then. */
function announce(id: string): void {
  addons.getChannel().emit('storyRendered', id);
}

/** The first match in the story, else the first one it renders outside of its root, as a portal does. */
function inStory(selector: string, root: HTMLElement): { selector: string; element(): Element } {
  return {
    selector,
    element() {
      const found = [...document.querySelectorAll(selector)].filter(
        (each) => each.closest(STORYBOOK_MARKUP) === null,
      );
      const element = found.find((each) => root.contains(each)) ?? found[0];
      if (element === undefined) {
        throw new TypeError(`probaraSnap(): no element matches "${selector}"`);
      }
      return element;
    },
  };
}

async function snap(
  story: ProbaraStoryContext,
  { name, options }: { name: string; options: ProbaraSnapOptions },
  context: Omit<ProbaraStoryHookContext, 'storyId'>,
): Promise<void> {
  announce(story.id);
  const given = { ...context, storyId: story.id };
  await probaraSnap(name, {
    ...options,
    before: () => hookOf(story, context.mode, 'before')?.(given),
    after: () => hookOf(story, context.mode, 'after')?.(given),
  });
}

function sizeNow(): SnapSize {
  return { width: window.innerWidth, height: window.innerHeight };
}

async function resize({ width, height }: SnapSize): Promise<void> {
  const now = sizeNow();
  if (now.width !== width || now.height !== height) await page.viewport(width, height);
}

async function emulate(media: MediaRequest): Promise<void> {
  const command = (
    commands as unknown as Record<string, (media: MediaRequest) => Promise<boolean>>
  )[MEDIA_COMMAND];
  if ((await command?.(media)) !== true) {
    throw new Error(
      '[probara] colorScheme and reducedMotion need the plugin of @probara/storybook/vitest, and Playwright as the browser provider',
    );
  }
}

/** Storybook adds the element of a story to the page before the story runs: what follows it is of the story, as a portal is. */
const added = new MutationObserver(keepFirst);
let storyRoot: HTMLElement | undefined;

function keepFirst(records: readonly MutationRecord[]): void {
  storyRoot ??= records
    .flatMap(({ addedNodes }) => [...addedNodes])
    .find((node) => node instanceof HTMLElement);
  if (storyRoot !== undefined) added.disconnect();
}

/** Where the test rendered the story. */
function testRoot(): HTMLElement {
  keepFirst(added.takeRecords());
  return storyRoot ?? document.body;
}

function freshRoot(): HTMLElement {
  document.getElementById(ROOT_ID)?.remove();
  modeRoot = document.createElement('div');
  modeRoot.id = ROOT_ID;
  document.body.append(modeRoot);
  return modeRoot;
}

export async function take(story: ComposedStory, capture: StoryCapture): Promise<void> {
  const { mode, globals, viewport, media } = capture;
  const size = sizeNow();
  const before = mediaNow();
  try {
    if (media !== undefined) await emulate(media);
    if (viewport !== undefined) await resize(viewport);
    let canvasElement = testRoot();
    if (mode !== undefined) {
      current = mode;
      canvasElement = freshRoot();
      await story.run({ globals, canvasElement });
    }
    await snap(story, capture, { globals, canvasElement, ...(mode === undefined ? {} : { mode }) });
  } finally {
    current = undefined;
    await resize(size);
    if (media !== undefined) await emulate(before);
  }
}

/** The page as a failed story left it: for whoever looks into the failure, so nothing it says replaces that one. */
export async function takeFailure(facts: StoryFacts, settings: PlanSettings): Promise<void> {
  try {
    const capture = failureCaptureOf(facts, settings);
    if (capture !== undefined) await probaraSnap(capture.name, capture.options);
  } catch (error) {
    console.warn(`[probara] no screenshot of the failed story ${facts.id}: ${String(error)}`);
  }
}

/** Forgets what the test before rendered, and tells the element of the next story from what it adds beside it. */
export function watchPage(): void {
  clearMode();
  storyRoot = undefined;
  added.disconnect();
  added.observe(document.body, { childList: true });
}

/** Takes the last mode off the page. */
export function clearMode(): void {
  modeRoot?.remove();
  modeRoot = undefined;
}

/** From here on the play functions take their screenshots, with these settings. */
export function openSlot(settings: PlanSettings): void {
  const slot: CaptureSlot = {
    async snap(context, name, options) {
      const mode = current;
      const capture = manualCaptureOf(factsOf(context, { play: true }), settings, {
        name,
        mode,
        options,
      });
      if (capture === undefined) return;
      const canvasElement = context.canvasElement ?? testRoot();
      const { element } = options;
      const how = {
        ...capture.options,
        ...(element === undefined ? {} : { element: inStory(element, canvasElement) }),
      };
      await snap(
        context,
        { name: capture.name, options: how },
        {
          globals: context.globals ?? {},
          canvasElement,
          ...(mode === undefined ? {} : { mode }),
        },
      );
    },
  };
  Reflect.set(globalThis, CAPTURE_SLOT, slot);
}
