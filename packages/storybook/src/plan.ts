import {
  snapPaddingOf,
  type ProbaraSnapOptions,
  type SnapCanvas,
  type SnapImageFormat,
  type SnapOrigin,
  type SnapSize,
  type SnapStory,
} from '@probara/core/browser';
import {
  checkParameters,
  isRecord,
  mergeSettings,
  ownParametersOf,
  type MediaRequest,
  type ProbaraCaptureOptions,
  type ProbaraFitToContent,
  type ProbaraStoryDefaults,
  type ProbaraStoryParameters,
  type ProbaraStoryTags,
} from './parameters.js';
import { VERSION } from './version.js';
import { viewportOf } from './viewport.js';

/** What is known of a story, however it is rendered. */
export interface StoryFacts {
  id: string;
  title?: string | undefined;
  name?: string | undefined;
  componentFile?: string | undefined;
  tags?: readonly string[] | undefined;
  play?: boolean | undefined;
  globals: Readonly<Record<string, unknown>>;
  parameters: Readonly<Record<string, unknown>>;
}

export interface PlanSettings {
  /** The selector of the element that holds the story: what is fitted to its content. */
  root: string;
  defaults?: ProbaraStoryDefaults | undefined;
  tags?: ProbaraStoryTags | undefined;
}

export interface StorySnapOptions extends ProbaraSnapOptions, SnapImageFormat, SnapOrigin {
  element?: string | undefined;
  ariaSnapshot?: boolean | undefined;
  disableHover?: boolean | undefined;
}

/** One screenshot of a story: how it is rendered, and how it is captured. */
export interface StoryCapture {
  name: string;
  /** The mode it is rendered again in; none for the story as its test rendered it. */
  mode?: string;
  globals: Record<string, unknown>;
  /** The globals of the mode alone. */
  set?: Record<string, unknown>;
  /** The size of the page, when the mode sets one. */
  viewport?: SnapSize;
  media?: MediaRequest;
  options: StorySnapOptions;
}

/** Options of a capture of a play function. */
export interface ManualOptions extends Omit<
  ProbaraCaptureOptions,
  'before' | 'after' | 'colorScheme' | 'reducedMotion'
> {
  /** The element to capture instead of the story, as a CSS selector. */
  element?: string | undefined;
  /** Space around the element, in CSS pixels. */
  padding?: ProbaraSnapOptions['padding'];
}

export interface ManualRequest {
  name: string;
  /** The mode the story is rendered in; none in the render of its test. */
  mode?: string | undefined;
  options?: ManualOptions | undefined;
}

/** What Storybook itself has in the page of a story, such as the buttons it hides: never what a capture asks for. */
export const STORYBOOK_MARKUP = ':is(.sb-wrapper, #storybook-docs, [id^="storybook-highlights"])';

const FIT = { padding: 16, zoom: 2 } as const;

function inStory<T>(id: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new TypeError(`[probara] the story ${id}: ${reason}`, { cause: error });
  }
}

function fitCss(root: string, fit: ProbaraFitToContent): string {
  const { padding = FIT.padding, zoom = FIT.zoom } = fit;
  const { top, right, bottom, left } = snapPaddingOf(padding);
  const sides = new Set([top, right, bottom, left]).size === 1 ? [top] : [top, right, bottom, left];
  const [vertical, horizontal] = top === bottom && left === right ? [top, right] : [];
  const shorthand = sides.length > 1 && vertical !== undefined ? [vertical, horizontal] : sides;
  const space = shorthand.map((side) => `${side}px`).join(' ');
  return `${root} { padding: ${space}; width: fit-content; height: fit-content; min-height: initial; zoom: ${zoom}; }`;
}

function canvasOf({ padding = FIT.padding }: ProbaraFitToContent): SnapCanvas {
  const { top, right, bottom, left } = snapPaddingOf(padding);
  return { padding: [top, right, bottom, left], ignore: STORYBOOK_MARKUP };
}

/** The settings of a story: the defaults, under its own parameters, which Storybook already merged. */
function settingsOf(
  story: StoryFacts,
  defaults: ProbaraStoryDefaults = {},
): ProbaraStoryParameters {
  const own = ownParametersOf(story.parameters);
  checkParameters(own);
  checkParameters(defaults);
  return mergeSettings<ProbaraStoryParameters>(defaults, own);
}

function isCaptured(
  story: StoryFacts,
  settings: ProbaraStoryParameters,
  { include, exclude = [] }: ProbaraStoryTags = {},
): boolean {
  const tags = story.tags ?? [];
  return (
    settings.disable !== true &&
    story.parameters.docsOnly !== true &&
    (include === undefined || include.some((tag) => tags.includes(tag))) &&
    !exclude.some((tag) => tags.includes(tag))
  );
}

function storyOf(story: StoryFacts, mode: string | undefined): SnapStory {
  const { id, title, name, componentFile, tags, play } = story;
  return {
    id,
    ...(title === undefined ? {} : { title }),
    ...(name === undefined ? {} : { name }),
    ...(componentFile === undefined ? {} : { componentFile }),
    ...(tags === undefined ? {} : { tags: [...tags] }),
    ...(play === undefined ? {} : { play }),
    ...(mode === undefined ? {} : { mode }),
  };
}

function snapOptionsOf(
  story: StoryFacts,
  settings: ManualOptions,
  { root, suffix, mode }: { root: string; suffix: string; mode: string | undefined },
): StorySnapOptions {
  const { fitToContent = true, fullPage, element, css, stabilize, baseName, ...kept } = settings;
  const fitted = element === undefined && fullPage !== true && fitToContent !== false;
  const styles = [
    ...(fitted ? [fitCss(root, isRecord(fitToContent) ? fitToContent : {})] : []),
    ...(css === undefined ? [] : [css]),
  ];
  const former = typeof baseName === 'string' ? [baseName] : baseName;
  return {
    ...kept,
    ...(fitted
      ? { element: root, canvas: canvasOf(isRecord(fitToContent) ? fitToContent : {}) }
      : element === undefined
        ? { fullPage: fullPage ?? true }
        : { element }),
    ...(styles.length === 0 ? {} : { css: styles.join('\n') }),
    stabilize:
      typeof stabilize === 'boolean' ? stabilize : { waitForAriaBusy: false, ...stabilize },
    ...(former === undefined ? {} : { baseName: former.map((name) => `${name}${suffix}`) }),
    story: storyOf(story, mode),
    sdk: { name: '@probara/storybook', version: VERSION },
  };
}

function without<Value extends object, Name extends keyof Value>(
  value: Value,
  ...names: Name[]
): Omit<Value, Name> {
  const kept = { ...value };
  for (const name of names) Reflect.deleteProperty(kept, name);
  return kept;
}

/** The settings of a capture, with the ones that are no option of `probaraSnap` apart. */
function apart({ colorScheme, reducedMotion, ...settings }: ProbaraStoryParameters): {
  how: ManualOptions;
  media: MediaRequest | undefined;
} {
  const media: MediaRequest = {
    ...(colorScheme === undefined ? {} : { colorScheme }),
    ...(reducedMotion === undefined
      ? {}
      : { reducedMotion: reducedMotion ? 'reduce' : 'no-preference' }),
  };
  const how = without(settings, 'disable', 'modes', 'before', 'after');
  return { how, media: Object.keys(media).length === 0 ? undefined : media };
}

/** What a mode changes of its story: the settings it is captured with, and the globals it is rendered with. */
function inMode(
  story: StoryFacts,
  settings: ProbaraStoryParameters,
  mode: string,
): { settings: ProbaraStoryParameters; set: Record<string, unknown>; viewport?: SnapSize } {
  const { probara, ...globals } = settings.modes?.[mode] ?? {};
  const set = without(globals, 'disabled');
  const viewport = viewportOf(story.parameters, set.viewport);
  return {
    settings: mergeSettings(
      viewport === undefined ? settings : without(settings, 'viewports'),
      probara,
    ),
    set,
    ...(viewport === undefined ? {} : { viewport }),
  };
}

/** The screenshots of a story, one per mode: none when it is disabled, only shown in docs or left out by its tags. */
export function capturesOf(
  story: StoryFacts,
  { root, defaults, tags }: PlanSettings,
): StoryCapture[] {
  return inStory(story.id, () => {
    const settings = settingsOf(story, defaults);
    if (!isCaptured(story, settings, tags)) return [];
    if (settings.modes === undefined) {
      const { how, media } = apart(settings);
      return [
        {
          name: story.id,
          globals: { ...story.globals },
          ...(media === undefined ? {} : { media }),
          options: snapOptionsOf(story, how, { root, suffix: '', mode: undefined }),
        },
      ];
    }
    return Object.entries(settings.modes)
      .filter(([, { disabled }]) => disabled !== true)
      .map(([mode]) => {
        const { settings: own, set, viewport } = inMode(story, settings, mode);
        const { how, media } = apart(own);
        const suffix = ` [${mode}]`;
        return {
          name: `${story.id}${suffix}`,
          mode,
          globals: { ...story.globals, ...set },
          set,
          ...(viewport === undefined ? {} : { viewport }),
          ...(media === undefined ? {} : { media }),
          options: snapOptionsOf(story, how, { root, suffix, mode }),
        };
      });
  });
}

/** The page as a story that failed left it: nothing of it is prepared, since nobody compares it. None of a story that is not captured. */
export function failureCaptureOf(
  story: StoryFacts,
  settings: PlanSettings,
): { name: string; options: StorySnapOptions } | undefined {
  const [first] = capturesOf(story, settings);
  if (first === undefined) return undefined;
  return {
    name: `${story.id} (failed)`,
    options: {
      fullPage: true,
      stabilize: false,
      failure: true,
      story: storyOf(story, undefined),
      sdk: first.options.sdk,
    },
  };
}

/** A screenshot a play function asks for: none in the first render of a story with modes, which take it. */
export function manualCaptureOf(
  story: StoryFacts,
  { root, defaults, tags }: PlanSettings,
  { name, mode, options }: ManualRequest,
): { name: string; options: StorySnapOptions } | undefined {
  return inStory(story.id, () => {
    const settings = settingsOf(story, defaults);
    if (!isCaptured(story, settings, tags)) return undefined;
    if (settings.modes !== undefined && mode === undefined) return undefined;
    const own = mode === undefined ? settings : inMode(story, settings, mode).settings;
    const suffix = `/${name}${mode === undefined ? '' : ` [${mode}]`}`;
    return {
      name: `${story.id}${suffix}`,
      options: snapOptionsOf(story, mergeSettings(apart(own).how, options), { root, suffix, mode }),
    };
  });
}
