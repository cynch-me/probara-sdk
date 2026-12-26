/**
 * The hooks of `@storybook/test-runner`: a screenshot of every story it visits, once its play function ended. They write
 * the captures to a folder; `@probara/storybook/test-runner-reporter` uploads them when the run ends.
 */
import { createSnapHelpers } from '@probara/playwright-reporter/capture';
import type { SnapSize } from '@probara/core/browser';
import { CAPTURE_SLOT } from './capture-slot.js';
import { CAPTURES_DIR_VARIABLE, writeCaptures, type CaptureFile } from './captures-dir.js';
import {
  checkParameters,
  type MediaRequest,
  type ProbaraStoryDefaults,
  type ProbaraStoryTags,
} from './parameters.js';
import { mediaNow } from './media-now.js';
import {
  capturesOf,
  failureCaptureOf,
  manualCaptureOf,
  type ManualOptions,
  STORYBOOK_MARKUP,
  type PlanSettings,
  type StoryCapture,
  type StoryFacts,
} from './plan.js';
import { callHook, hasRendered, markPage, readStory, renderStory } from './test-runner-page.js';
import { DEFAULT_VIEWPORT, defaultViewportOf, viewportOf } from './viewport.js';

export type { ProbaraStoryDefaults, ProbaraStoryTags } from './parameters.js';

/** Options of {@link probaraTestRunner}. */
export interface ProbaraTestRunnerOptions {
  /** Defaults of every story, under the `probara` parameters of the preview, the components and the stories. */
  parameters?: ProbaraStoryDefaults | undefined;
  /** The stories to capture, by their tags. The others are still visited. */
  tags?: ProbaraStoryTags | undefined;
}

/** What the test runner gives its hooks. */
export interface ProbaraTestContext {
  id: string;
  title: string;
  name: string;
  /** The story or its play function failed. */
  hasFailure?: boolean;
}

/** The hooks for the config of the test runner. */
export interface ProbaraTestRunnerHooks {
  preVisit(page: object, context: ProbaraTestContext): Promise<void>;
  postVisit(page: object, context: ProbaraTestContext): Promise<void>;
}

/** The part of Playwright's page the hooks use. */
interface RunnerPage {
  context(): { browser(): { browserType(): { name(): string } } | null };
  emulateMedia(media: MediaRequest): Promise<void>;
  evaluate<Input, Output>(run: (input: Input) => Output, input: Input): Promise<Awaited<Output>>;
  exposeBinding(
    name: string,
    call: (source: unknown, request: PageRequest) => unknown,
  ): Promise<void>;
  setViewportSize(size: SnapSize): Promise<void>;
  viewportSize(): SnapSize | null;
}

/** What a play function asks for, as the page sends it. */
interface PageRequest {
  id: string;
  name: string;
  options: ManualOptions;
}

type ProbaraSnap = ReturnType<typeof createSnapHelpers>['probaraSnap'];
type SnapPage = Extract<Parameters<ProbaraSnap>[0], { viewportSize(): unknown }>;
type SnapOptions = NonNullable<Parameters<ProbaraSnap>[2]>;

/** The visit of a story: what it captured so far, and the mode it is rendered in now. */
interface Visit {
  attachments: CaptureFile[];
  mode: string | undefined;
  snap: ProbaraSnap;
}

const BINDING = '__probaraStorybookSnap';
const RENDERS = '__probaraStorybookRenders';
const ROOT = '#storybook-root';

function newVisit(): Visit {
  const attempt = { attachments: [] };
  return {
    attachments: attempt.attachments,
    mode: undefined,
    snap: createSnapHelpers(() => attempt).probaraSnap,
  };
}

async function factsOf(page: RunnerPage, id: string): Promise<StoryFacts & { file?: string }> {
  return { id, ...(await page.evaluate(readStory, id)) };
}

/** The size a story asks for. A name nothing defines leaves it at the default one, as Storybook does. */
function ownViewport({ parameters, globals }: StoryFacts): SnapSize {
  try {
    return (
      viewportOf(parameters, globals.viewport) ?? defaultViewportOf(parameters) ?? DEFAULT_VIEWPORT
    );
  } catch {
    return DEFAULT_VIEWPORT;
  }
}

/** The first match in the story, else the first one it renders outside of its root, as a portal does. */
async function inStory(page: RunnerPage, selector: string): Promise<SnapOptions['element']> {
  const opened = page as unknown as SnapPage;
  const matches = opened.locator(selector);
  const inside = matches.and(opened.locator(`:is(${ROOT}, ${ROOT} *)`));
  const outside = matches.and(opened.locator(`:not(${STORYBOOK_MARKUP}, ${STORYBOOK_MARKUP} *)`));
  const found = ((await inside.count()) > 0 ? inside : outside).first();
  return typeof found.describe === 'function' ? found.describe(selector) : found;
}

function warnOfFailure(id: string, error: unknown): void {
  console.warn(`[probara] no screenshot of the failed story ${id}: ${String(error)}`);
}

async function resize(page: RunnerPage, size: SnapSize): Promise<void> {
  const now = page.viewportSize();
  if (now?.width !== size.width || now.height !== size.height) await page.setViewportSize(size);
}

/**
 * The hooks that capture the stories. In `.storybook/test-runner.ts`:
 * `export default probaraTestRunner()`, or call `preVisit` and `postVisit` from hooks of your own.
 *
 * @throws on an option that is not valid.
 */
export function probaraTestRunner(options: ProbaraTestRunnerOptions = {}): ProbaraTestRunnerHooks {
  const { parameters: defaults, tags } = options;
  if (defaults !== undefined) checkParameters(defaults);
  const settings: PlanSettings = { root: ROOT, defaults, tags };
  const visits = new WeakMap<object, Visit>();
  let warned = false;

  function capturesDir(): string | undefined {
    const dir = process.env[CAPTURES_DIR_VARIABLE];
    if (dir === '') return undefined;
    if (dir === undefined && !warned) {
      warned = true;
      console.warn(
        '[probara] no story is captured: add @probara/storybook/test-runner-reporter to the reporters of the test runner',
      );
    }
    return dir;
  }

  async function snap(
    page: RunnerPage,
    { snap: probaraSnap, mode }: Visit,
    id: string,
    { name, options: how }: { name: string; options: SnapOptions },
  ): Promise<void> {
    await probaraSnap(page as unknown as SnapPage, name, {
      ...how,
      before: () => page.evaluate(callHook, { storyId: id, mode, hook: 'before' as const }),
      after: () => page.evaluate(callHook, { storyId: id, mode, hook: 'after' as const }),
    });
  }

  async function take(
    page: RunnerPage,
    visit: Visit,
    story: StoryFacts,
    capture: StoryCapture,
  ): Promise<void> {
    const { mode, media, viewport } = capture;
    const mediaBefore = media === undefined ? undefined : await page.evaluate(mediaNow, undefined);
    let reset: Record<string, unknown> | undefined;
    try {
      if (media !== undefined) await page.emulateMedia(media);
      await resize(page, viewport ?? ownViewport(story));
      if (mode !== undefined) {
        visit.mode = mode;
        const { before } = await page.evaluate(renderStory, {
          storyId: story.id,
          globals: capture.set ?? {},
          play: true,
        });
        reset = before;
      }
      await snap(page, visit, story.id, capture);
    } finally {
      visit.mode = undefined;
      if (mediaBefore !== undefined) await page.emulateMedia(mediaBefore);
      if (reset !== undefined) {
        await page.evaluate(renderStory, { storyId: story.id, globals: reset, play: false });
      }
    }
  }

  /** The page as a failed story left it: nothing that goes wrong here replaces the failure. */
  async function takeFailure(page: RunnerPage, visit: Visit, story: StoryFacts): Promise<void> {
    try {
      const capture = failureCaptureOf(story, settings);
      if (capture === undefined) return;
      await visit.snap(page as unknown as SnapPage, capture.name, capture.options);
    } catch (error) {
      warnOfFailure(story.id, error);
    }
  }

  /**
   * Renders a story the test runner passed without rendering it, as it does with one Jest retries: Storybook shows it
   * already. Answers whether it passes; the result of the runner stays as it is.
   */
  async function renderAgain(page: RunnerPage, visit: Visit, story: StoryFacts): Promise<boolean> {
    try {
      await page.evaluate(renderStory, { storyId: story.id, globals: {}, play: true });
      return true;
    } catch (error) {
      console.warn(
        `[probara] the test runner passed the story ${story.id} on a retry without rendering it, and it fails: ${String(error)}`,
      );
      await takeFailure(page, visit, story);
      return false;
    }
  }

  function write(
    dir: string,
    page: RunnerPage,
    visit: Visit,
    { id, title, name, file }: ProbaraTestContext & { file?: string | undefined },
  ): void {
    if (visit.attachments.length === 0) return;
    writeCaptures(dir, [id, page.context().browser()?.browserType().name()], {
      ...(file === undefined ? {} : { file: file.replace(/^\.\//, '') }),
      titlePath: [title, name],
      attachments: visit.attachments,
    });
  }

  return {
    async preVisit(target) {
      if (capturesDir() === undefined) return;
      const page = target as RunnerPage;
      const known = visits.has(page);
      visits.set(page, newVisit());
      if (!known) {
        await page.exposeBinding(BINDING, async (_, { id, name, options: how }) => {
          const visit = visits.get(page) ?? newVisit();
          const story = await factsOf(page, id);
          const capture = manualCaptureOf(story, settings, {
            name,
            mode: visit.mode,
            options: how,
          });
          if (capture === undefined) return;
          if (visit.mode === undefined) await resize(page, ownViewport(story));
          const { element } = how;
          await snap(page, visit, id, {
            name: capture.name,
            options: {
              ...capture.options,
              ...(element === undefined ? {} : { element: await inStory(page, element) }),
            },
          });
        });
      }
      await page.evaluate(markPage, {
        slot: CAPTURE_SLOT,
        binding: BINDING,
        renders: RENDERS,
      });
    },
    async postVisit(target, context) {
      const dir = capturesDir();
      if (dir === undefined) return;
      const page = target as RunnerPage;
      const visit = visits.get(page) ?? newVisit();
      const visited = { storyId: context.id, renders: RENDERS };
      if (context.hasFailure === true) {
        try {
          if (!(await page.evaluate(hasRendered, visited))) {
            warnOfFailure(context.id, 'it did not render');
            return;
          }
          const story = await factsOf(page, context.id);
          await takeFailure(page, visit, story);
          write(dir, page, visit, { ...context, file: story.file });
        } catch (error) {
          warnOfFailure(context.id, error);
        }
        return;
      }
      const story = await factsOf(page, context.id);
      const rendered = await page.evaluate(hasRendered, visited);
      if (!rendered && !(await renderAgain(page, visit, story))) {
        write(dir, page, visit, { ...context, file: story.file });
        return;
      }
      try {
        for (const capture of capturesOf(story, settings)) await take(page, visit, story, capture);
      } catch (error) {
        await takeFailure(page, visit, story);
        throw error;
      } finally {
        await resize(page, DEFAULT_VIEWPORT);
        write(dir, page, visit, { ...context, file: story.file });
      }
    },
  };
}
