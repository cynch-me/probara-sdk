/**
 * `probaraSnap(name)` of a test that runs in a browser: a screenshot for Probara Snap, taken through the browser
 * provider's own screenshot (`page.screenshot` of Vitest's browser context) and handed to the reporter as two files of
 * the attempt, as `probara.attach()` hands any file over. What holds the page still is core's (`createSnapPage`), and so is
 * the reading on the Node side. The ARIA snapshot and the text snapshot travel the same way. No Node import: the browser
 * loads it.
 */
import {
  checkSnapName,
  checkSnapOptions,
  duplicateSnapName,
  hiddenSnapElement,
  settleSnapPage,
  SNAP_CONTENT_TYPE,
  SNAP_IMAGE_CONTENT_TYPE,
  SNAP_MASK_COLOR,
  SNAP_MASK_SELECTORS,
  SNAP_NAME,
  SNAP_TEXT_CONTENT_TYPE,
  snapDefaultsOf,
  snapFactsOf,
  snapPaddingOf,
  snapViewportsOf,
  waitForSnapLook,
  withSnapDefaults,
  type ProbaraSnapOptions as PageSnapOptions,
  type SnapArea,
  type SnapCanvas,
  type SnapCaptureDefaults,
  type SnapDescription,
  type SnapDetails,
  type SnapHookTools,
  type SnapImageFormat,
  type SnapLook,
  type SnapOrigin,
  type SnapPage,
  type SnapPageContext,
  type SnapPageFacts,
} from '@probara/core/browser';
import type { CurrentTest, RunningTest, TestSuite } from './current-test-slot.js';

/** The slot of the browser's `page` on `globalThis`, set by the browser setup file of the Vitest major. */
export const BROWSER_PAGE_KEY = Symbol.for('@probara/vitest-reporter/browser-page/v1');

/** The slot of the capture defaults on `globalThis`, as the reporter provided them: set by the browser setup file. */
export const SNAP_DEFAULTS_SLOT = Symbol.for('@probara/vitest-reporter/snap-defaults/v1');

/** How long the page has to settle when `timeout` is unset. */
const SETTLE_MS = 10_000;
const MAX_NAME = 255;

/** The part of Vitest's `page` a capture uses: with `save: false` it answers the image in base64. */
export interface SnapBrowserPage {
  screenshot(options: SnapImageFormat & { save: false; element?: unknown }): Promise<unknown>;
  viewport(width: number, height: number): Promise<unknown>;
}

/** An element to capture: a CSS selector, the element, or a locator of Vitest. */
export type SnapElementTarget = string | object;

/** Options of {@link SnapHelpers.probaraSnap}. */
export interface ProbaraSnapOptions extends PageSnapOptions, SnapImageFormat {
  /** The element to capture instead of the page: a CSS selector, an element or a locator. */
  element?: SnapElementTarget | undefined;
  /** The part of the page to capture, in CSS pixels. */
  clip?: SnapArea | undefined;
  /** Move the mouse off the page when it is over an element (Playwright provider). Defaults to `true`. */
  disableHover?: boolean | undefined;
  /** Capture the ARIA snapshot of the same target too, under the same name (Playwright provider). Defaults to `false`. */
  ariaSnapshot?: boolean | undefined;
  /** Called before each capture, once the viewport is set and before the page is held still. */
  before?: ((tools: SnapHookTools) => unknown) | undefined;
  /** Called after each capture, with the page as it was. */
  after?: (() => unknown) | undefined;
}

/** Options of {@link SnapHelpers.probaraAriaSnapshot}. */
export type ProbaraAriaSnapshotOptions = Pick<
  ProbaraSnapOptions,
  | 'after'
  | 'animations'
  | 'baseName'
  | 'before'
  | 'css'
  | 'description'
  | 'element'
  | 'hide'
  | 'locale'
  | 'remove'
  | 'stabilize'
  | 'tag'
  | 'timeout'
>;

/** Options of {@link SnapHelpers.probaraTextSnapshot}. */
export interface ProbaraTextSnapshotOptions extends Pick<
  SnapDetails,
  'tag' | 'description' | 'baseName'
> {
  /** The name of the snapshot, unique within the test. The titles of the test and a count when unset. */
  name?: string | undefined;
  /** The file extension its text is shown as, such as `json` or `html`. Defaults to `txt`. */
  extension?: string | undefined;
  /** Makes the text of any content, a string too. By default a string is kept, and any other value printed as Vitest does. */
  serialize?: ((content: unknown) => string) | undefined;
}

/** What the platform gives the helpers. */
export interface SnapRuntime {
  /** The running test, as the `probara.*` helpers find it. */
  current(): CurrentTest | undefined;
  /** Vitest's `page`, or `undefined` outside browser mode. */
  page(): SnapBrowserPage | undefined;
  /** The page side of a new capture. */
  held(): SnapPage;
  document():
    | {
        readonly documentElement: unknown;
        readonly body: unknown;
        querySelector(selector: string): unknown;
      }
    | undefined;
  /** `probara.attach()`: the way a file of the attempt reaches the reporter. */
  attach(file: { name: string; body: string | Uint8Array; contentType: string }): Promise<void>;
  /** The ARIA snapshot of an element, or `undefined` when the provider takes none. */
  aria(element: unknown): Promise<string | undefined>;
  /** The version of the browser, or `undefined` when the provider does not say it. */
  browserVersion(): Promise<string | undefined>;
  /** Moves the mouse off the page when it is over an element. */
  unhover(): Promise<void>;
  /** Shows the frame of the test at its real size, until the function it answers is called. */
  unscale(): () => void;
  /** Grows the frame of the test to hold its whole document, until the function it answers is called. */
  grow(sides: 'height' | 'both'): () => void;
  /** The text of a value that is no string. */
  serialize(content: unknown): string;
  warn(message: string): void;
  /** The capture defaults of the run. */
  defaults(): SnapCaptureDefaults | undefined;
}

export interface SnapHelpers {
  probaraSnap: (name?: string, options?: ProbaraSnapOptions) => Promise<void>;
  probaraAriaSnapshot: (name?: string, options?: ProbaraAriaSnapshotOptions) => Promise<void>;
  probaraTextSnapshot: (content: unknown, options?: ProbaraTextSnapshotOptions) => Promise<void>;
}

export const NOT_IN_BROWSER =
  'probaraSnap() takes screenshots in browser mode only: nothing is captured in this test';

function fail(message: string): never {
  throw new TypeError(`probaraSnap(): ${message}`);
}

/** The bytes of a base64 text, without `Buffer`: a browser has none. */
function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** What one try of a test took so far: a retry and a repeat take everything again. */
interface Taken {
  attempt: string;
  names: Set<string>;
  captures: number;
  unnamed: number;
}

function titleOf(test: RunningTest): string {
  const titles = [test.name];
  let suite: TestSuite | undefined = test.suite;
  for (; suite !== undefined && suite.filepath === undefined; suite = suite.suite) {
    if (suite.name !== '') titles.unshift(suite.name);
  }
  return titles.join(' > ');
}

/** The name given, or the titles of the test and how many unnamed captures it took. */
function nameOf(name: string | undefined, test: RunningTest, taken: Taken): string {
  if (name === undefined) {
    taken.unnamed += 1;
    const count = ` ${taken.unnamed}`;
    return `${titleOf(test).slice(0, MAX_NAME - count.length)}${count}`;
  }
  if (taken.names.has(name)) throw duplicateSnapName(name);
  return name;
}

function hasElement(target: object): target is { element(): unknown } {
  return typeof (target as { element?: unknown }).element === 'function';
}

function checkCapture(options: ProbaraSnapOptions): void {
  checkSnapOptions(options);
  const { element, padding, clip } = options;
  if (padding !== undefined) {
    snapPaddingOf(padding);
    if (element === undefined) fail('padding needs an element');
  }
  if (clip !== undefined && element !== undefined) fail('clip needs a page, not an element');
}

/** The helpers, bound to a platform. */
export function createSnapHelpers(runtime: SnapRuntime): SnapHelpers {
  const attempts = new WeakMap<object, Taken>();
  let warned = false;

  function takenBy({ test }: CurrentTest): Taken {
    const attempt = `${test.result?.repeatCount ?? 0}/${test.result?.retryCount ?? 0}`;
    const kept = attempts.get(test);
    if (kept?.attempt === attempt) return kept;
    const taken = { attempt, names: new Set<string>(), captures: 0, unnamed: 0 };
    attempts.set(test, taken);
    return taken;
  }

  function warnOnce(): void {
    if (!warned) runtime.warn(NOT_IN_BROWSER);
    warned = true;
  }

  async function attach(
    description: SnapDescription,
    contentType: string,
    body: string | Uint8Array,
  ): Promise<void> {
    await runtime.attach({
      name: SNAP_NAME,
      body: JSON.stringify(description),
      contentType: SNAP_CONTENT_TYPE,
    });
    await runtime.attach({ name: SNAP_NAME, body, contentType });
  }

  function targetOf(element: SnapElementTarget | undefined): unknown {
    if (element === undefined) return undefined;
    if (typeof element === 'string') {
      return runtime.document()?.querySelector(element) ?? fail(`no element matches "${element}"`);
    }
    return hasElement(element) ? element.element() : element;
  }

  /** The element to capture, once it can be seen. */
  async function elementOf(
    held: SnapPage,
    { element: wanted, timeout = SETTLE_MS }: ProbaraSnapOptions,
    canvas: SnapCanvas | undefined,
  ): Promise<{ element: unknown; look: SnapLook } | undefined> {
    if (wanted === undefined) return undefined;
    let element: unknown;
    let missing: Error | undefined;
    const look = await waitForSnapLook(() => {
      try {
        element = targetOf(wanted);
        missing = undefined;
      } catch (error) {
        missing = error instanceof Error ? error : new Error(String(error));
        return undefined;
      }
      return held.look(element, canvas);
    }, timeout);
    if (missing !== undefined) throw missing;
    if (look !== undefined) return { element, look };
    throw hiddenSnapElement(typeof wanted === 'string' || 'selector' in wanted ? wanted : element);
  }

  async function shoot(
    page: SnapBrowserPage,
    held: SnapPage,
    options: ProbaraSnapOptions,
  ): Promise<Uint8Array> {
    const { padding, clip, fullPage, type, quality } = options;
    const { canvas } = options as SnapOrigin;
    const found = await elementOf(held, options, canvas);
    held.cover(
      [...SNAP_MASK_SELECTORS, ...(options.mask ?? [])],
      options.maskColor ?? SNAP_MASK_COLOR,
    );
    let element = found?.element;
    if (found !== undefined && (padding !== undefined || found.look === 'content')) {
      const { top, right, bottom, left } = snapPaddingOf(padding ?? 0);
      element = held.frame({ element, padding: [top, right, bottom, left], canvas });
    } else if (clip !== undefined) element = held.frame({ area: clip });
    else if (element === undefined && fullPage === true) {
      element = runtime.document()?.documentElement;
    }
    const base64 = await page.screenshot({
      save: false,
      ...(element === undefined ? {} : { element }),
      ...(type === undefined ? {} : { type }),
      ...(quality === undefined ? {} : { quality }),
    });
    if (typeof base64 !== 'string' || base64 === '') {
      throw new Error('probaraSnap(): the browser provider answered no screenshot');
    }
    return bytesOf(base64);
  }

  async function captureOnce(
    page: SnapBrowserPage,
    options: ProbaraSnapOptions,
    wanted: { image: boolean; aria: boolean },
  ): Promise<{ facts: SnapPageFacts; image?: Uint8Array; aria?: string }> {
    const held = runtime.held();
    const context: SnapPageContext = { ...options, viewports: options.viewports !== undefined };
    const settle = () =>
      settleSnapPage(
        {
          hold: () => {
            held.hold(context);
          },
          pending: () => held.pending(),
          fix: () => {
            held.fix();
          },
          restore: () => {
            held.restore();
          },
        },
        options.timeout ?? SETTLE_MS,
      );
    await options.before?.({
      stabilize: async () => {
        await settle();
        held.restore();
      },
    });
    if (wanted.image && options.disableHover !== false) await runtime.unhover();
    await settle();
    const scale = runtime.unscale();
    let shrink = (): void => undefined;
    try {
      const facts = held.facts();
      if (wanted.image && (options.element !== undefined || options.clip !== undefined)) {
        shrink = runtime.grow('both');
      } else if (wanted.image && options.fullPage === true) shrink = runtime.grow('height');
      const aria = wanted.aria
        ? await runtime.aria(targetOf(options.element) ?? runtime.document()?.body)
        : undefined;
      if (wanted.aria && aria === undefined) {
        fail('an ARIA snapshot needs the Playwright provider, with Playwright 1.49 or later');
      }
      return {
        facts,
        ...(aria === undefined ? {} : { aria }),
        ...(wanted.image ? { image: await shoot(page, held, options) } : {}),
      };
    } finally {
      shrink();
      scale();
      held.restore();
    }
  }

  async function take(
    given: string | undefined,
    asked: ProbaraSnapOptions,
    kind: 'image' | 'aria',
  ): Promise<void> {
    // A story brings the defaults of its own package.
    const options = !('story' in asked)
      ? withSnapDefaults(asked, snapDefaultsOf(runtime.defaults(), kind))
      : asked;
    const wanted = {
      image: kind === 'image',
      aria: kind === 'aria' || options.ariaSnapshot === true,
    };
    if (given !== undefined) checkSnapName(given);
    checkCapture(options);
    const sizes =
      options.viewports === undefined ? [undefined] : snapViewportsOf(options.viewports);
    const page = runtime.page();
    const found = runtime.current();
    if (page === undefined || found === undefined) {
      warnOnce();
      return;
    }
    const taken = takenBy(found);
    const name = nameOf(given, found.test, taken);
    taken.names.add(name);
    const captureIndex = taken.captures;
    taken.captures += 1;
    const browserVersion = await runtime.browserVersion();
    const original = options.viewports === undefined ? undefined : runtime.held().facts().viewport;
    try {
      for (const size of sizes) {
        if (size !== undefined) await page.viewport(size.width, size.height);
        const { facts, image, aria } = await captureOnce(page, options, wanted);
        await options.after?.();
        const description: SnapDescription = {
          name,
          captureIndex,
          ...snapFactsOf(options, facts),
          ...(browserVersion === undefined ? {} : { browserVersion }),
        };
        if (image !== undefined) await attach(description, SNAP_IMAGE_CONTENT_TYPE, image);
        if (aria !== undefined) {
          delete description.diff;
          await attach(
            { ...description, kind: 'aria', ...(image === undefined ? {} : { parentName: name }) },
            SNAP_TEXT_CONTENT_TYPE,
            aria,
          );
        }
      }
    } finally {
      if (original !== undefined) await page.viewport(original.width, original.height);
    }
  }

  return {
    probaraSnap: (name, options = {}) => take(name, options, 'image'),
    probaraAriaSnapshot: (name, options = {}) => take(name, options, 'aria'),
    probaraTextSnapshot: async (content, options = {}) => {
      const { name: given, extension = 'txt', serialize, ...details } = options;
      if (given !== undefined) checkSnapName(given);
      checkSnapOptions(details);
      if (!/^[a-z0-9]{1,16}$/i.test(extension))
        fail('extension must be letters and digits, such as json');
      const found = runtime.current();
      if (found === undefined) {
        warnOnce();
        return;
      }
      const taken = takenBy(found);
      const name = nameOf(given, found.test, taken);
      const text =
        serialize?.(content) ??
        (typeof content === 'string' ? content : runtime.serialize(content));
      taken.names.add(name);
      const captureIndex = taken.captures;
      taken.captures += 1;
      await attach(
        { name, kind: 'text', captureIndex, extension, ...snapFactsOf(details, undefined) },
        SNAP_TEXT_CONTENT_TYPE,
        text,
      );
    },
  };
}
