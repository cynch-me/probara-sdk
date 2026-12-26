/**
 * What the `probaraSnap` of an adapter and its reporter agree on, in the browser and in Node alike:
 * how a Probara Snap screenshot travels (two attachments of the attempt, a description then its
 * PNG), the options of a capture, and the styles that hold the page still. Platform-neutral: no
 * Node import, so it is part of `@probara/core/browser` too.
 */
import type {
  SnapDetails,
  SnapOrigin,
  SnapDiff,
  SnapPadding,
  SnapSettling,
  SnapSize,
  SnapStory,
  SnapTool,
  SnapViewport,
} from './snap-options.js';
import type { SnapPageFacts } from './snap-page.js';

/** The name of both attachments of a screenshot. */
export const SNAP_NAME = '_probara_snap';
/** The content type of the description ({@link SnapDescription}), as JSON. */
export const SNAP_CONTENT_TYPE = 'application/vnd.probara.snap+json';
/** The content type of the PNG that follows its description. */
export const SNAP_IMAGE_CONTENT_TYPE = 'application/vnd.probara.snap+png';
/** The content type of the text that follows its description: an ARIA snapshot, or a text snapshot. */
export const SNAP_TEXT_CONTENT_TYPE = 'application/vnd.probara.snap+text';

/** The elements a page asks to be masked in every screenshot. */
export const SNAP_MASK_SELECTORS = [
  '[data-probara-snap="blackout"]',
  '[data-probara-snap-mask]',
] as const;
/** The color of the box painted over a masked element: Playwright's own mask color. */
export const SNAP_MASK_COLOR = '#FF00FF';

const MAX_NAME_LENGTH = 255;

/** Options every `probaraSnap` has. */
export interface SnapCommonOptions extends SnapDetails, SnapSettling {
  /** Take the whole document instead of the viewport. Defaults to `false`. */
  fullPage?: boolean | undefined;
  /** The color of the masks. Defaults to `#FF00FF`. */
  maskColor?: string | undefined;
  /** Space around the element, in CSS pixels, never outside of the page. */
  padding?: SnapPadding | undefined;
  /**
   * Take a screenshot at each of these sizes, then give the page its own back. The name stays the same: a screenshot
   * is told apart by its viewport.
   */
  viewports?: readonly SnapViewport[] | undefined;
}

/** Options of a `probaraSnap` that runs in the page. */
export interface ProbaraSnapOptions extends SnapCommonOptions {
  /** CSS selectors of elements painted over, besides `data-probara-snap="blackout"` and `data-probara-snap-mask`. */
  mask?: readonly string[] | undefined;
  /** CSS selectors of elements made invisible, keeping their space, besides `data-probara-snap-hide`. */
  hide?: readonly string[] | undefined;
  /** CSS selectors of elements taken out of the layout, besides `data-probara-snap="removed"`. */
  remove?: readonly string[] | undefined;
}

/** What a capture says of what it took, besides its name. */
export interface SnapFacts {
  /** What was taken; a screenshot when unset. */
  kind?: 'aria' | 'text' | 'failure';
  /** For an ARIA snapshot taken with a screenshot: the name of that screenshot. */
  parentName?: string;
  /** The extension of the file of a text snapshot, such as `json`. */
  extension?: string;
  /** Such as `chromium`. */
  browser?: string;
  viewport?: SnapSize;
  colorMode?: 'light' | 'dark';
  /** The page the screenshot was taken of, when it is an http or https URL. */
  url?: string;
  browserVersion?: string;
  automationLibrary?: SnapTool;
  diff?: SnapDiff;
  tags?: readonly string[];
  description?: string;
  locale?: string;
  mediaType?: 'screen' | 'print';
  /** The size of the whole page. */
  document?: SnapSize;
  baseName?: string | readonly string[];
  story?: SnapStory;
  /** The Probara package that took it, when not the one that uploads it. */
  sdk?: SnapTool | undefined;
}

/** What the description attachment of a screenshot holds. */
export interface SnapDescription extends SnapFacts {
  name: string;
  /** Which call of the test took it, from 0: the screenshots of one call, one per viewport, share it. */
  captureIndex?: number;
  /** How many times the test may be retried. */
  retries?: number;
}

/** What the options and the page say of a screenshot, as its description holds it. */
export function snapFactsOf(
  options: SnapDetails & SnapOrigin,
  page: SnapPageFacts | undefined,
): SnapFacts {
  const { diff, tag, description, baseName, story, sdk, failure } = options;
  const locale = options.locale ?? page?.locale;
  const url = snapPageUrl(page?.url);
  return {
    ...(failure === true ? { kind: 'failure' as const } : {}),
    ...(page === undefined
      ? {}
      : {
          viewport: page.viewport,
          colorMode: page.colorMode,
          mediaType: page.mediaType,
          document: page.document,
        }),
    ...(url === undefined ? {} : { url }),
    ...(locale === undefined ? {} : { locale }),
    ...(diff === undefined ? {} : { diff }),
    ...(tag === undefined ? {} : { tags: typeof tag === 'string' ? [tag] : [...tag] }),
    ...(description === undefined ? {} : { description }),
    ...(baseName === undefined ? {} : { baseName }),
    ...(story === undefined ? {} : { story }),
    ...(sdk === undefined ? {} : { sdk }),
  };
}

/** `href` when it is an http or https URL: the only pages Probara Snap records. */
export function snapPageUrl(href: unknown): string | undefined {
  if (typeof href !== 'string') return undefined;
  try {
    const { protocol } = new URL(href);
    return protocol === 'http:' || protocol === 'https:' ? href : undefined;
  } catch {
    return undefined;
  }
}

export function checkSnapName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME_LENGTH) {
    throw new TypeError(
      `probaraSnap(): the name must be a non-blank string of at most ${MAX_NAME_LENGTH} characters`,
    );
  }
}

function calledInMessage(element: unknown): string {
  if (typeof element === 'string') return `"${element}"`;
  const { selector, tagName, id } = element as Record<'selector' | 'tagName' | 'id', unknown>;
  if (typeof selector === 'string' && selector !== '') return `"${selector}"`;
  if (typeof tagName !== 'string') return 'to capture';
  return `<${tagName.toLowerCase()}${typeof id === 'string' && id !== '' ? ` id="${id}"` : ''}>`;
}

/** The error of an element nobody sees, named by its selector (given as such, or by a locator or a jQuery collection), else by its tag. */
export function hiddenSnapElement(element: unknown): Error {
  return new Error(
    `probaraSnap(): the element ${calledInMessage(element)} is hidden or has no size, so there is nothing to capture`,
  );
}

/** The error of a name used twice in one test. */
export function duplicateSnapName(name: string): Error {
  return new Error(
    `probaraSnap(): the name "${name}" is already used in this test: screenshot names must be unique within a test`,
  );
}
