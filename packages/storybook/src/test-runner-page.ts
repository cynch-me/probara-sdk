/**
 * What the test runner evaluates in the page of Storybook. Playwright sends the source of each function, so none of them
 * refers to anything outside of it.
 */

/** What the page says of a story: its own parameters without their functions, which cannot leave it. */
export interface PageStory {
  title?: string;
  name?: string;
  tags?: string[];
  play: boolean;
  file?: string;
  componentFile?: string;
  globals: Record<string, unknown>;
  parameters: Record<string, unknown>;
}

interface StorybookChannel {
  on(event: string, listener: (data: unknown) => void): void;
  off(event: string, listener: (data: unknown) => void): void;
  emit(event: string, data: unknown): void;
}

interface PreparedStory {
  title?: string;
  name?: string;
  tags?: string[];
  playFunction?: unknown;
  parameters: Record<string, unknown>;
}

interface StorybookPreview {
  channel: StorybookChannel;
  storyStoreValue: {
    storyIndex: { entries: Record<string, { importPath?: string; componentPath?: string }> };
    userGlobals?: { globals: Record<string, unknown> };
    /** The name of `userGlobals` before Storybook 8.2. */
    globals?: { globals: Record<string, unknown> };
    loadStory(request: { storyId: string }): Promise<PreparedStory>;
    getStoryContext(story: PreparedStory): { globals: Record<string, unknown> };
  };
}

/**
 * Marks the page as captured, sends what the play functions ask for to `binding`, and notes in `renders` the stories that
 * render from now on.
 */
export function markPage({
  slot,
  binding,
  renders,
}: {
  slot: string;
  binding: string;
  renders: string;
}): void {
  const noted = Reflect.get(globalThis, renders) as string[] | undefined;
  if (noted === undefined) {
    const ids: string[] = [];
    Reflect.set(globalThis, renders, ids);
    const listen = () => {
      const channel = Reflect.get(globalThis, '__STORYBOOK_ADDONS_CHANNEL__') as
        StorybookChannel | undefined;
      if (channel === undefined) {
        setTimeout(listen, 10);
        return;
      }
      channel.on('storyRenderPhaseChanged', (data) => {
        const { newPhase, storyId } = data as { newPhase?: string; storyId?: string };
        if (newPhase === 'rendering' && storyId !== undefined) ids.push(storyId);
      });
      channel.on('storyRendered', (id) => {
        ids.push(String(id));
      });
      for (const event of ['storyErrored', 'storyThrewException']) {
        channel.on(event, () => {
          ids.push('*');
        });
      }
    };
    listen();
  } else {
    noted.length = 0;
  }
  Reflect.set(globalThis, slot, {
    snap: ({ id }: { id: string }, name: string, options: unknown) =>
      (Reflect.get(globalThis, binding) as (request: unknown) => Promise<void>)({
        id,
        name,
        options,
      }),
  });
}

/** Whether the story rendered, or failed to, since `markPage`. */
export function hasRendered({ storyId, renders }: { storyId: string; renders: string }): boolean {
  const noted = (Reflect.get(globalThis, renders) ?? []) as string[];
  return noted.includes(storyId) || noted.includes('*');
}

export async function readStory(storyId: string): Promise<PageStory> {
  const { __STORYBOOK_PREVIEW__: preview } = globalThis as unknown as {
    __STORYBOOK_PREVIEW__: StorybookPreview;
  };
  const store = preview.storyStoreValue;
  const story = await store.loadStory({ storyId });
  const entry = store.storyIndex.entries[storyId];
  const { title, name, tags, parameters } = story;
  return JSON.parse(
    JSON.stringify({
      title,
      name,
      tags,
      play: typeof story.playFunction === 'function',
      file: entry?.importPath,
      componentFile: entry?.componentPath,
      globals: store.getStoryContext(story).globals,
      parameters: {
        docsOnly: parameters.docsOnly,
        viewport: parameters.viewport,
        probara: parameters.probara,
        chromatic: parameters.chromatic,
      },
    }),
  ) as PageStory;
}

/**
 * Sets globals and waits until the story rendered with them. With `play`, the story then renders from the start, play
 * function included. Answers the globals there were, for the ones it set.
 */
export async function renderStory({
  storyId,
  globals,
  play,
}: {
  storyId: string;
  globals: Record<string, unknown>;
  play: boolean;
}): Promise<{ before: Record<string, unknown> }> {
  const { __STORYBOOK_PREVIEW__: preview, __STORYBOOK_MODULE_CORE_EVENTS__: events } =
    globalThis as unknown as {
      __STORYBOOK_PREVIEW__: StorybookPreview;
      __STORYBOOK_MODULE_CORE_EVENTS__?: Record<string, unknown>;
    };
  const { channel, storyStoreValue } = preview;
  // Before Storybook 8.6 no event follows a story that failed, and `storyRendered` is the last one of any other.
  const finishes = events === undefined || 'STORY_FINISHED' in events;
  const LAST = finishes ? 'storyFinished' : 'storyRendered';
  const FAILURES = [
    'storyErrored',
    'storyThrewException',
    'playFunctionThrewException',
    'unhandledErrorsWhilePlaying',
  ];
  const rendered = (event: string, data: unknown) =>
    new Promise<void>((resolve, reject) => {
      let failure: string | undefined;
      const fail = (error: unknown) => {
        const first = (Array.isArray(error) ? error[0] : error) as
          { message?: string; description?: string } | undefined;
        failure ??= first?.message ?? first?.description ?? 'the story failed';
        if (!finishes) finish(storyId);
      };
      const finish = (finished: unknown) => {
        const id =
          typeof finished === 'string' ? finished : (finished as { storyId?: string }).storyId;
        if (id !== storyId) return;
        for (const name of FAILURES) channel.off(name, fail);
        channel.off(LAST, finish);
        if (failure === undefined) resolve();
        else reject(new Error(failure));
      };
      for (const name of FAILURES) channel.on(name, fail);
      channel.on(LAST, finish);
      channel.emit(event, data);
    });
  const kept = (storyStoreValue.userGlobals ?? storyStoreValue.globals)?.globals ?? {};
  const before = Object.fromEntries(Object.keys(globals).map((name) => [name, kept[name]]));
  if (!play || Object.keys(globals).length > 0) await rendered('updateGlobals', { globals });
  if (play) await rendered('forceRemount', { storyId });
  return { before };
}

/** Calls a hook of the story, the one of its mode first. */
export async function callHook({
  storyId,
  mode,
  hook,
}: {
  storyId: string;
  mode: string | undefined;
  hook: 'before' | 'after';
}): Promise<void> {
  const { __STORYBOOK_PREVIEW__: preview } = globalThis as unknown as {
    __STORYBOOK_PREVIEW__: StorybookPreview;
  };
  const store = preview.storyStoreValue;
  const story = await store.loadStory({ storyId });
  type Hooked = Record<string, unknown> & {
    modes?: Record<string, { probara?: Record<string, unknown> }>;
  };
  const own = (story.parameters.probara ?? {}) as Hooked;
  const found = (mode === undefined ? undefined : own.modes?.[mode]?.probara?.[hook]) ?? own[hook];
  if (typeof found !== 'function') return;
  await (found as (context: unknown) => unknown)({
    storyId,
    ...(mode === undefined ? {} : { mode }),
    globals: store.getStoryContext(story).globals,
    canvasElement: document.getElementById('storybook-root') ?? document.body,
  });
}
