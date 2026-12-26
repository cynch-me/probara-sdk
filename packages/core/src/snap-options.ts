/**
 * The options every `probaraSnap` shares, whatever framework takes the screenshot: the viewports, the
 * padding of an element, how a screenshot is compared, and the steps that hold the page still.
 * Platform-neutral: no Node import, so it is part of `@probara/core/browser` too.
 */
import type { SnapCanvas } from './snap-page.js';

export interface SnapSize {
  width: number;
  height: number;
}

/** The devices `viewports` takes by name, each in the shape it is held in: a phone upright, a laptop wide. */
export const SNAP_VIEWPORTS = {
  'pro-display': { width: 3008, height: 1692 },
  'studio-display': { width: 2560, height: 1440 },
  'imac-24': { width: 2240, height: 1260 },
  'macbook-16': { width: 1536, height: 960 },
  'macbook-15': { width: 1440, height: 900 },
  'macbook-13': { width: 1280, height: 800 },
  'macbook-neo': { width: 1204, height: 753 },
  'macbook-11': { width: 1366, height: 768 },
  'ipad-13-pro': { width: 1032, height: 1376 },
  'ipad-11-pro-m5': { width: 834, height: 1210 },
  'ipad-13-air': { width: 1024, height: 1366 },
  'ipad-11-air': { width: 820, height: 1180 },
  'ipad-11': { width: 820, height: 1180 },
  'ipad-12-pro': { width: 1024, height: 1366 },
  'ipad-11-pro': { width: 834, height: 1194 },
  'ipad-10': { width: 810, height: 1080 },
  'ipad-10-pro': { width: 834, height: 1112 },
  'ipad-9-pro': { width: 768, height: 1024 },
  'ipad-2': { width: 768, height: 1024 },
  'ipad-mini-a17': { width: 744, height: 1133 },
  'ipad-mini': { width: 768, height: 1024 },
  'iphone-air': { width: 420, height: 912 },
  'iphone-17': { width: 402, height: 874 },
  'iphone-17-pro': { width: 402, height: 874 },
  'iphone-17-pro-max': { width: 440, height: 956 },
  'iphone-17e': { width: 390, height: 844 },
  'iphone-16': { width: 393, height: 852 },
  'iphone-16e': { width: 390, height: 844 },
  'iphone-16-plus': { width: 430, height: 932 },
  'iphone-16-pro': { width: 402, height: 874 },
  'iphone-16-pro-max': { width: 440, height: 956 },
  'iphone-15': { width: 393, height: 852 },
  'iphone-15-plus': { width: 430, height: 932 },
  'iphone-15-pro': { width: 393, height: 852 },
  'iphone-15-pro-max': { width: 430, height: 932 },
  'iphone-14': { width: 390, height: 844 },
  'iphone-14-plus': { width: 428, height: 926 },
  'iphone-14-pro': { width: 393, height: 852 },
  'iphone-14-pro-max': { width: 430, height: 932 },
  'iphone-13': { width: 390, height: 844 },
  'iphone-13-mini': { width: 375, height: 812 },
  'iphone-13-pro': { width: 390, height: 844 },
  'iphone-13-pro-max': { width: 428, height: 926 },
  'iphone-12': { width: 390, height: 844 },
  'iphone-12-mini': { width: 375, height: 812 },
  'iphone-12-pro': { width: 390, height: 844 },
  'iphone-12-pro-max': { width: 428, height: 926 },
  'iphone-11': { width: 414, height: 896 },
  'iphone-11-pro': { width: 375, height: 812 },
  'iphone-11-pro-max': { width: 414, height: 896 },
  'iphone-xr': { width: 414, height: 896 },
  'iphone-x': { width: 375, height: 812 },
  'iphone-6+': { width: 414, height: 736 },
  'iphone-se2': { width: 375, height: 667 },
  'iphone-8': { width: 375, height: 667 },
  'iphone-7': { width: 375, height: 667 },
  'iphone-6': { width: 375, height: 667 },
  'iphone-5': { width: 320, height: 568 },
  'iphone-4': { width: 320, height: 480 },
  'iphone-3': { width: 320, height: 480 },
  'samsung-s10': { width: 360, height: 760 },
  'samsung-note9': { width: 414, height: 846 },
} as const satisfies Record<string, SnapSize>;

export type SnapViewportPreset = keyof typeof SNAP_VIEWPORTS;

/** A size, a device, or a device turned: `portrait` is taller than wide, `landscape` wider than tall. */
export type SnapViewport =
  | SnapSize
  | SnapViewportPreset
  | { preset: SnapViewportPreset; orientation?: 'portrait' | 'landscape' | undefined };

/** Space around an element, in CSS pixels: one number, or the CSS `padding` shorthand as a list. */
export type SnapPadding =
  | number
  | readonly [number]
  | readonly [number, number]
  | readonly [number, number, number]
  | readonly [number, number, number, number];

export interface SnapSides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface SnapArea extends SnapSize {
  x: number;
  y: number;
}

const DIFF_PRESETS = ['strict', 'sensitive', 'standard', 'tolerant', 'relaxed'] as const;
const DIFF_ANTIALIASING = ['classic', 'subpixel', 'off'] as const;

export interface SnapDiffDetector {
  /** How much the color of a pixel must change to count, from 0 (any change) to 1. */
  colorThreshold: number;
  /** How much must change: pixels (`'20px'`), a share (`'0.5%'`), or the smaller (`'min(20px, 0.02%)'`). */
  minDiffArea: string;
}

/** How a screenshot is compared with its baseline: a preset, from the most sensitive to the least, or detectors. */
export type SnapDiff =
  | (typeof DIFF_PRESETS)[number]
  | {
      /** From 1 to 8: the screenshot changed when any of them finds a change. */
      detectors: readonly SnapDiffDetector[];
      antialiasing?: (typeof DIFF_ANTIALIASING)[number] | undefined;
    };

const STEPS = [
  'waitForFonts',
  'waitForImages',
  'loadLargestSrcset',
  'waitForAriaBusy',
  'waitForBackgroundImages',
  'pauseGifs',
  'pauseSvgAnimations',
  'hideCarets',
  'hideScrollbars',
  'disableSpellcheck',
  'fontAntialiasing',
  'roundImageSize',
  'stabilizeSticky',
] as const;

/** The steps that hold the page still, each on unless it is `false`. */
export interface SnapStabilizeSteps {
  /** Wait for the fonts of the page. */
  waitForFonts?: boolean | undefined;
  /** Load every image at once, lazy ones included, and wait for them. One that fails to load is not waited for. */
  waitForImages?: boolean | undefined;
  /** With `viewports`, load the largest candidate of each `srcset`: a browser keeps the largest one it loaded. */
  loadLargestSrcset?: boolean | undefined;
  /** Wait until no visible element has `aria-busy="true"`. */
  waitForAriaBusy?: boolean | undefined;
  /**
   * Wait for the CSS background images of the elements marked with `data-probara-snap-background` and inside them;
   * `true` for the whole page, or the elements of a selector.
   */
  waitForBackgroundImages?: boolean | { selector: string } | undefined;
  /** Show the first frame of each GIF (`.gif`, or marked with `data-probara-snap-gif`). */
  pauseGifs?: boolean | undefined;
  /** Hold SVG animations that repeat forever at their start. */
  pauseSvgAnimations?: boolean | undefined;
  hideCarets?: boolean | undefined;
  hideScrollbars?: boolean | undefined;
  /** No spelling marks under the text of fields. */
  disableSpellcheck?: boolean | undefined;
  /** One font smoothing on every system. */
  fontAntialiasing?: boolean | undefined;
  /** Round the size of images to whole pixels. */
  roundImageSize?: boolean | undefined;
  /** In a full page, hold fixed and sticky elements where they are, when that moves nothing. */
  stabilizeSticky?: boolean | undefined;
}

export type SnapStabilize = boolean | SnapStabilizeSteps;

/** A tool and its version, such as the test framework that drove the browser. */
export interface SnapTool {
  name: string;
  version: string;
}

/** The Storybook story a screenshot shows. */
export interface SnapStory {
  /** Such as `components-button--primary`. */
  id: string;
  /** The title of its component, such as `Components/Button`. */
  title?: string;
  /** Its own name, such as `Primary`. */
  name?: string;
  /** The file of its component. */
  componentFile?: string;
  tags?: readonly string[];
  /** Whether it has a play function. */
  play?: boolean;
  /** The mode it was rendered in, such as `dark`. */
  mode?: string;
}

/** What is said of a screenshot, and how it is compared: the same in every framework. */
export interface SnapDetails {
  /** How this screenshot is compared: a preset or detectors, instead of the setting of the project. */
  diff?: SnapDiff | undefined;
  /** Tags of the screenshot. */
  tag?: string | readonly string[] | undefined;
  /** What the screenshot shows, for its reviewer. */
  description?: string | undefined;
  /** The language of the page, as a BCP 47 tag. Defaults to the `lang` of its `<html>`. */
  locale?: string | undefined;
  /** The names of the screenshots to compare with, the first that has a baseline, instead of its own. */
  baseName?: string | readonly string[] | undefined;
}

/** What a package built on a reporter says of its screenshots, beside the options of `probaraSnap`. */
export interface SnapOrigin {
  /** The Storybook story the screenshot shows. */
  story?: SnapStory | undefined;
  /** The Probara package that took it, when not the one that uploads it. */
  sdk?: SnapTool | undefined;
  /** The element to capture is what a story renders into: its content is captured, wherever the page shows it. */
  canvas?: SnapCanvas | undefined;
  /** The screenshot shows a failure: it is kept for each attempt, and never compared. */
  failure?: boolean | undefined;
}

/** The file format of a screenshot, where the framework takes more than one. */
export interface SnapImageFormat {
  /** `jpeg` makes smaller files of pages full of photos, at the cost of exact pixels. Defaults to `png`. */
  type?: 'png' | 'jpeg' | undefined;
  /** The quality of a `jpeg`, from 0 to 100. */
  quality?: number | undefined;
}

/** How the page is held still. */
export interface SnapSettling {
  /** CSS of the capture alone. While it is taken, `<html>` has the class `probara-snap`. */
  css?: string | undefined;
  /** `false` skips every stabilization step, an object the ones it sets to `false`. Defaults to `true`. */
  stabilize?: SnapStabilize | undefined;
  /** `allow` leaves CSS animations and transitions running. Defaults to `disabled`. */
  animations?: 'disabled' | 'allow' | undefined;
  /** How long the page has to settle, in milliseconds. */
  timeout?: number | undefined;
}

/** What `before` is handed. */
export interface SnapHookTools {
  /** Waits until the page settled, as the capture does right after the hook. */
  stabilize(): Promise<void>;
}

function fail(message: string): never {
  throw new TypeError(`probaraSnap(): ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function presetSizeOf(name: unknown): SnapSize {
  if (typeof name !== 'string' || !Object.hasOwn(SNAP_VIEWPORTS, name)) {
    fail(`${JSON.stringify(name)} is no viewport preset`);
  }
  const { width, height } = SNAP_VIEWPORTS[name as SnapViewportPreset];
  return { width, height };
}

function sizeOf(viewport: unknown): SnapSize {
  if (typeof viewport === 'string') return presetSizeOf(viewport);
  if (!isRecord(viewport)) fail('a viewport is a size, a preset or { preset, orientation }');
  if ('preset' in viewport) {
    const size = presetSizeOf(viewport.preset);
    const { orientation } = viewport;
    if (orientation === undefined) return size;
    if (orientation !== 'portrait' && orientation !== 'landscape') {
      fail('orientation must be portrait or landscape');
    }
    const short = Math.min(size.width, size.height);
    const long = Math.max(size.width, size.height);
    return orientation === 'portrait'
      ? { width: short, height: long }
      : { width: long, height: short };
  }
  const { width, height } = viewport;
  if (!isLength(width) || !isLength(height)) {
    fail('a viewport needs a width and a height, in whole pixels');
  }
  return { width, height };
}

/** The sizes of `viewports`, in order and each once: a second screenshot of one size would be the same one. */
export function snapViewportsOf(viewports: readonly SnapViewport[]): SnapSize[] {
  if (!Array.isArray(viewports) || viewports.length === 0) {
    fail('viewports must be a list with at least one viewport');
  }
  const sizes = new Map<string, SnapSize>();
  for (const viewport of viewports) {
    const size = sizeOf(viewport);
    sizes.set(`${size.width}x${size.height}`, size);
  }
  return [...sizes.values()];
}

/** The padding on each side, read as the CSS shorthand. */
export function snapPaddingOf(padding: SnapPadding): SnapSides {
  const values: unknown[] = Array.isArray(padding) ? (padding as unknown[]) : [padding];
  if (
    values.length < 1 ||
    values.length > 4 ||
    !values.every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
  ) {
    fail('padding must be a number from 0, or a list of 1 to 4 of them');
  }
  const [top = 0, right = top, bottom = top, left = right] = values as number[];
  return { top, right, bottom, left };
}

/** `area` in whole pixels, tolerating the noise of floats: a box at 10.0000001 starts at 10. */
function enclosing({ x, y, width, height }: SnapArea): SnapArea {
  const noise = 1e-3;
  const left = Math.floor(x + noise);
  const top = Math.floor(y + noise);
  return {
    x: left,
    y: top,
    width: Math.ceil(x + width - noise) - left,
    height: Math.ceil(y + height - noise) - top,
  };
}

/** The part of the page to capture for an element with a padding: never outside `bounds`. */
export function snapPaddedArea(box: SnapArea, sides: SnapSides, bounds: SnapArea): SnapArea {
  const wanted = enclosing({
    x: box.x - sides.left,
    y: box.y - sides.top,
    width: box.width + sides.left + sides.right,
    height: box.height + sides.top + sides.bottom,
  });
  const within = enclosing(bounds);
  const x = Math.max(wanted.x, within.x);
  const y = Math.max(wanted.y, within.y);
  const width = Math.min(wanted.x + wanted.width, within.x + within.width) - x;
  const height = Math.min(wanted.y + wanted.height, within.y + within.height) - y;
  if (width <= 0 || height <= 0) fail('the element is outside of the page');
  return { x, y, width, height };
}

/** Whether `value` is a pixel count, a share up to 100%, or the smaller of one of each. */
function isDiffArea(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const unitOf = (amount: string): string | undefined => {
    const [, count, unit] = /^(\d+(?:\.\d+)?)(px|%)$/.exec(amount.trim()) ?? [];
    return unit === '%' && Number(count) > 100 ? undefined : unit;
  };
  const [, first, second] = /^min\(([^,]+),([^,]+)\)$/.exec(value.trim()) ?? [];
  if (first === undefined || second === undefined) return unitOf(value) !== undefined;
  const units = [unitOf(first), unitOf(second)];
  return units.includes('px') && units.includes('%');
}

function checkDiff(diff: unknown): void {
  if (!isRecord(diff)) {
    if (!(DIFF_PRESETS as readonly unknown[]).includes(diff)) {
      fail('diff must be strict, sensitive, standard, tolerant or relaxed, or { detectors }');
    }
    return;
  }
  const { detectors, antialiasing } = diff;
  if (!Array.isArray(detectors) || detectors.length < 1 || detectors.length > 8) {
    fail('diff must have 1 to 8 detectors');
  }
  for (const detector of detectors as unknown[]) {
    const { colorThreshold, minDiffArea } = isRecord(detector) ? detector : {};
    if (typeof colorThreshold !== 'number' || !(colorThreshold >= 0 && colorThreshold <= 1)) {
      fail('the colorThreshold must be a number from 0 to 1 in each detector of diff');
    }
    if (!isDiffArea(minDiffArea)) {
      fail(
        'the minDiffArea must be a pixel count (20px), a share (0.5%) or the smaller of both (min(20px, 0.02%)) in each detector of diff',
      );
    }
  }
  if (
    antialiasing !== undefined &&
    !(DIFF_ANTIALIASING as readonly unknown[]).includes(antialiasing)
  ) {
    fail('the antialiasing of diff must be classic, subpixel or off');
  }
}

/** Whether `diff` is a comparison Probara takes. */
export function isSnapDiff(diff: unknown): diff is SnapDiff {
  try {
    checkDiff(diff);
    return true;
  } catch {
    return false;
  }
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isTextOrTexts(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 && value.every(isText) : isText(value);
}

function isLocale(value: unknown): boolean {
  try {
    return isText(value) && Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
}

function checkStabilize(stabilize: unknown): void {
  if (typeof stabilize === 'boolean') return;
  if (!isRecord(stabilize)) fail('stabilize must be a boolean or an object of steps');
  const unknown = Object.keys(stabilize).find(
    (name) => !(STEPS as readonly string[]).includes(name),
  );
  if (unknown !== undefined) fail(`"${unknown}" is no stabilization step`);
}

function checkImageFormat({ type, quality }: Record<string, unknown>): void {
  if (type !== undefined && type !== 'png' && type !== 'jpeg') fail('type must be png or jpeg');
  if (quality === undefined) return;
  if (!Number.isInteger(quality) || (quality as number) < 0 || (quality as number) > 100) {
    fail('quality must be a whole number from 0 to 100');
  }
  if (type !== 'jpeg') fail('quality is for the type jpeg alone');
}

export const THRESHOLD_REMOVED =
  'threshold is no option any more: use diff, such as "tolerant" or { detectors }';

/** Refuses a wrong value of the options every framework shares, before anything is captured. */
export function checkSnapOptions(options: SnapDetails & SnapSettling & SnapImageFormat): void {
  const {
    threshold,
    diff,
    tag,
    description,
    locale,
    baseName,
    stabilize,
    animations,
    timeout,
    css,
  } = options as Record<string, unknown>;
  if (threshold !== undefined) fail(THRESHOLD_REMOVED);
  if (diff !== undefined) checkDiff(diff);
  if (tag !== undefined && !isTextOrTexts(tag))
    fail('tag must be a non-blank text, or a list of them');
  if (description !== undefined && typeof description !== 'string')
    fail('description must be a text');
  if (locale !== undefined && !isLocale(locale))
    fail('locale must be a language tag, such as es-CO');
  if (baseName !== undefined && !isTextOrTexts(baseName))
    fail('baseName must be a name, or a list of them');
  if (stabilize !== undefined) checkStabilize(stabilize);
  if (animations !== undefined && animations !== 'disabled' && animations !== 'allow') {
    fail('animations must be disabled or allow');
  }
  if (timeout !== undefined && !(typeof timeout === 'number' && timeout >= 0)) {
    fail('timeout must be a number of milliseconds');
  }
  if (css !== undefined && typeof css !== 'string') fail('css must be a text');
  checkImageFormat(options as Record<string, unknown>);
}
