import type {
  SnapDetails,
  SnapImageFormat,
  SnapPadding,
  SnapSettling,
  SnapViewport,
} from '@probara/core/browser';

/** How a story is fitted: its canvas shrinks to its content, with some space around it, and is enlarged. */
export interface ProbaraFitToContent {
  /** Space around the content, in CSS pixels: one number, or the CSS `padding` shorthand as a list. Defaults to `16`. */
  padding?: SnapPadding | undefined;
  /** How much the content is enlarged, so a small change shows. Defaults to `2`. */
  zoom?: number | undefined;
}

/** What `before` and `after` are given. They run in the page of the story. */
export interface ProbaraStoryHookContext {
  storyId: string;
  /** The mode the story is rendered in, when it has modes. */
  mode?: string;
  globals: Record<string, unknown>;
  canvasElement: HTMLElement;
}

export type ProbaraStoryHook = (context: ProbaraStoryHookContext) => unknown;

/** How a story is captured: everything but which captures it has. */
export interface ProbaraCaptureOptions extends SnapDetails, SnapSettling, SnapImageFormat {
  /**
   * Capture the content of the story instead of the page. `true` by default, with a padding of `16` and a zoom of `2`;
   * `false` captures the page.
   */
  fitToContent?: boolean | ProbaraFitToContent | undefined;
  /** `true` captures the whole page instead of the content of the story; `false` keeps to the viewport what is not fitted. */
  fullPage?: boolean | undefined;
  /** CSS selectors of elements painted over, besides the ones marked with `data-probara-snap="blackout"`. */
  mask?: readonly string[] | undefined;
  /** The color of the masks. Defaults to `#FF00FF`. */
  maskColor?: string | undefined;
  /** CSS selectors of elements made invisible, keeping their space. */
  hide?: readonly string[] | undefined;
  /** CSS selectors of elements taken out of the layout. */
  remove?: readonly string[] | undefined;
  /** Capture the ARIA snapshot of the story too, under the same name. Defaults to `false`. */
  ariaSnapshot?: boolean | undefined;
  /** Move the mouse off the page when it is over an element. Defaults to `true`. */
  disableHover?: boolean | undefined;
  /** What `prefers-color-scheme` says while the story is captured. Needs Playwright as the browser provider. */
  colorScheme?: 'light' | 'dark' | undefined;
  /** What `prefers-reduced-motion` says while the story is captured. Needs Playwright as the browser provider. */
  reducedMotion?: boolean | undefined;
  /**
   * Take a screenshot at each of these sizes, without rendering the story again. A mode with a `viewport` of its own
   * keeps to it.
   */
  viewports?: readonly SnapViewport[] | undefined;
  /** Called in the page before each capture, once the viewport is set. */
  before?: ProbaraStoryHook | undefined;
  /** Called in the page after each capture. */
  after?: ProbaraStoryHook | undefined;
}

/** A mode: the globals the story is rendered with, such as `theme`, `locale` or `viewport`. */
export interface ProbaraStoryMode {
  /** Leaves out a mode the component or the preview set. */
  disabled?: boolean | undefined;
  /** How this mode alone is captured, over the options of the story. */
  probara?: ProbaraCaptureOptions | undefined;
  [global: string]: unknown;
}

/** The `probara` key of the parameters of a story, a component or the preview. */
export interface ProbaraStoryParameters extends ProbaraCaptureOptions {
  /** Take no screenshot of the story, not even the ones of its play function. Defaults to `false`. */
  disable?: boolean | undefined;
  /** Render and capture the story once in each of these modes, by name, instead of once. */
  modes?: Record<string, ProbaraStoryMode> | undefined;
}

/** The defaults a plugin or a test runner sets for every story: no function, since they are sent to the browser. */
export type ProbaraStoryDefaults = Omit<ProbaraStoryParameters, 'before' | 'after'>;

/** Which stories are captured, by their tags. */
export interface ProbaraStoryTags {
  /** Capture the stories with one of these tags alone. */
  include?: readonly string[] | undefined;
  /** Capture no story with one of these tags. Wins over `include`. */
  exclude?: readonly string[] | undefined;
}

export interface MediaRequest {
  colorScheme?: 'light' | 'dark';
  reducedMotion?: 'reduce' | 'no-preference';
}

/** The height of a page whose viewport says only a width. */
const MOVED_HEIGHT = 720;

const HOW: ReadonlySet<string> = new Set<keyof ProbaraCaptureOptions>([
  'after',
  'animations',
  'ariaSnapshot',
  'baseName',
  'before',
  'colorScheme',
  'css',
  'description',
  'diff',
  'disableHover',
  'fitToContent',
  'fullPage',
  'hide',
  'locale',
  'mask',
  'maskColor',
  'quality',
  'reducedMotion',
  'remove',
  'stabilize',
  'tag',
  'timeout',
  'type',
  'viewports',
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The settings of `over` over the ones of `base`, one at a time; the steps, the fit and the modes one by one too. */
export function mergeSettings<T extends object>(base: T, over: object | undefined): T {
  const merged = { ...base } as Record<string, unknown>;
  if (isRecord(over) && over.type !== undefined) delete merged.quality;
  for (const [key, value] of Object.entries(over ?? {})) {
    if (value === undefined) continue;
    const kept = merged[key];
    merged[key] =
      key !== 'diff' && isRecord(kept) && isRecord(value) ? mergeSettings(kept, value) : value;
  }
  return merged as T;
}

/** What `parameters.chromatic` says of the modes, the viewports and the disabling, as the settings of a story. */
function movedSettings({
  disable,
  disableSnapshot,
  modes,
  viewports,
}: Record<string, unknown>): Record<string, unknown> {
  const widths = Array.isArray(viewports)
    ? (viewports as unknown[]).filter(
        (width) => typeof width === 'number' && Number.isFinite(width) && Math.round(width) > 0,
      )
    : [];
  // Brackets hold the mode in the name of a screenshot, and what is no mode there is none here.
  const moved = Object.entries(isRecord(modes) ? modes : {}).flatMap(([name, mode]) => {
    if (!isRecord(mode) || name.trim() === '') return [];
    const { disable: disabled, ...globals } = mode;
    const own = name.replaceAll('[', '(').replaceAll(']', ')');
    return [[own, disabled === true ? { ...globals, disabled } : globals] as const];
  });
  return {
    ...(disable === true || disableSnapshot === true ? { disable: true } : {}),
    ...(widths.length === 0
      ? {}
      : {
          viewports: (widths as number[]).map((width) => ({
            width: Math.round(width),
            height: MOVED_HEIGHT,
          })),
        }),
    ...(moved.length === 0 ? {} : { modes: Object.fromEntries(moved) }),
  };
}

/** The `probara` parameters of a story, each over the one `chromatic` has for the same setting. */
export function ownParametersOf({
  probara = {},
  chromatic,
}: Readonly<Record<string, unknown>>): unknown {
  return isRecord(chromatic) && isRecord(probara)
    ? { ...movedSettings(chromatic), ...probara }
    : probara;
}

function unknownOf(settings: object, more: readonly string[]): string | undefined {
  const set = Object.entries(settings).flatMap(([key, value]) =>
    value === undefined ? [] : [key],
  );
  if (set.includes('threshold')) {
    throw new TypeError(
      'threshold is no option any more: use diff, such as "tolerant" or { detectors }',
    );
  }
  return set.find((key) => !HOW.has(key) && !more.includes(key));
}

function checkHow({ colorScheme, fitToContent }: Record<string, unknown>): void {
  if (colorScheme !== undefined && colorScheme !== 'light' && colorScheme !== 'dark') {
    throw new TypeError('colorScheme must be light or dark');
  }
  const zoom = isRecord(fitToContent) ? fitToContent.zoom : undefined;
  if (zoom !== undefined && !(typeof zoom === 'number' && zoom > 0)) {
    throw new TypeError('zoom must be a number above 0');
  }
}

/** Refuses a wrong `probara` parameter, before anything is captured. */
export function checkParameters(value: unknown): asserts value is ProbaraStoryParameters {
  if (!isRecord(value)) throw new TypeError('parameters.probara must be an object');
  const unknown = unknownOf(value, ['disable', 'modes']);
  if (unknown !== undefined) {
    throw new TypeError(`parameters.probara: "${unknown}" is no option`);
  }
  checkHow(value);
  if (value.modes === undefined) return;
  if (!isRecord(value.modes)) throw new TypeError('modes must be an object of modes, by name');
  for (const [name, mode] of Object.entries(value.modes)) {
    if (name.trim() === '' || /[[\]]/.test(name)) {
      throw new TypeError(`"${name}": the name of a mode is a non-blank text without brackets`);
    }
    if (!isRecord(mode)) throw new TypeError(`the mode "${name}" must be an object of globals`);
    const { probara } = mode;
    if (probara === undefined) continue;
    if (!isRecord(probara)) {
      throw new TypeError(`the probara of the mode "${name}" must be an object`);
    }
    const odd = unknownOf(probara, []);
    if (odd !== undefined) throw new TypeError(`"${odd}" is no option of a mode`);
    checkHow(probara);
  }
}
