import { probaraSnap, type ProbaraSnapOptions } from '@probara/vitest-reporter/browser';
import type { SnapSize } from '@probara/core/browser';
import { addons } from 'storybook/preview-api';
import { afterEach, beforeEach, inject, type TestContext } from 'vitest';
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
  capturesOf,
  manualCaptureOf,
  type PlanSettings,
  type StoryCapture,
  STORYBOOK_MARKUP,
  type StoryFacts,
} from './plan.js';
import { SETTINGS_KEY } from './vitest-settings.js';

/** Every mode renders the story again, so a story with many of them outlives the timeout of a hook. */
const CAPTURE_TIMEOUT_MS = 300_000;
/** The element a story renders in, as in Storybook: the addons look for it. */
const ROOT_ID = 'storybook-root';

/** The story as the Storybook addon composes it for the test. */
interface ComposedStory extends ProbaraStoryContext {
  play?: unknown;
  run(context: { globals: Record<string, unknown>; canvasElement: HTMLElement }): Promise<unknown>;
}

const settings: PlanSettings = { root: 'body', ...inject(SETTINGS_KEY) };

/** The mode the story is rendered in now. */
let current: string | undefined;
let modeRoot: HTMLElement | undefined;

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

function factsOf(
  { id, title, name, tags, globals, parameters }: ProbaraStoryContext,
  more: Partial<StoryFacts> = {},
): StoryFacts {
  return { id, title, name, tags, globals: globals ?? {}, parameters: parameters ?? {}, ...more };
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
      '[probara] colorScheme and reducedMotion need Playwright as the browser provider',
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

async function take(story: ComposedStory, capture: StoryCapture): Promise<void> {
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

beforeEach(() => {
  modeRoot?.remove();
  modeRoot = undefined;
  storyRoot = undefined;
  added.disconnect();
  added.observe(document.body, { childList: true });
});

afterEach(async (context) => {
  const story = composedOf(context);
  if (story === undefined || context.task.result?.state === 'fail') return;
  const facts = factsOf(story, {
    name: context.task.name,
    play: story.play !== undefined,
    componentFile: componentFileOf(context),
  });
  for (const capture of capturesOf(facts, settings)) await take(story, capture);
}, CAPTURE_TIMEOUT_MS);
