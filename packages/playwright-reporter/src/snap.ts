/**
 * `probaraSnap(page, name)`: a screenshot for Probara Snap, taken in the worker and handed to the
 * reporter as two attachments of the attempt, a description ({@link SNAP_CONTENT_TYPE}) followed by
 * its PNG ({@link SNAP_IMAGE_CONTENT_TYPE}) or its text. Like the metadata of `probara.*`, they belong to one
 * attempt, survive blob reports and `merge-reports`, and are never uploaded as result attachments.
 */
import {
  test,
  type ElementHandle,
  type Frame,
  type JSHandle,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import {
  checkSnapName,
  checkSnapOptions,
  duplicateSnapName,
  SNAP_CONTENT_TYPE,
  SNAP_IMAGE_CONTENT_TYPE,
  SNAP_MASK_COLOR,
  SNAP_MASK_SELECTORS,
  SNAP_NAME,
  SNAP_TEXT_CONTENT_TYPE,
  settleSnapPage,
  snapFactsOf,
  snapPaddedArea,
  snapPaddingOf,
  snapPageScript,
  snapPageUrl,
  snapViewportsOf,
  type SnapArea,
  type SnapCommonOptions,
  type SnapDescription,
  type SnapDetails,
  type SnapHookTools,
  type SnapPage,
  type SnapPageContext,
  type SnapPageFacts,
  type SnapSettling,
  type SnapSize,
} from '@probara/core';

/** How long a page has to settle when `timeout` is unset. */
const SETTLE_MS = 10_000;

/** What a screenshot is taken of. */
export type SnapTarget = Page | Frame | Locator;

/** One element of the target: which one, and what a selector must also match, as in `page.locator`. */
export interface SnapElementOptions {
  /** The element to capture instead of the page: a selector, a locator or a handle. */
  element?: string | Locator | ElementHandle | undefined;
  /** With a selector or a locator as `element`: the element contains this one. */
  has?: Locator | undefined;
  hasNot?: Locator | undefined;
  /** With a selector or a locator as `element`: the element contains this text. */
  hasText?: string | RegExp | undefined;
  hasNotText?: string | RegExp | undefined;
}

/** Elements left out of a capture. */
export interface SnapHiding {
  /** Elements made invisible, keeping their space, besides `data-probara-snap-hide`. */
  hide?: readonly (string | Locator)[] | undefined;
  /** Elements taken out of the layout, besides `data-probara-snap="removed"`. */
  remove?: readonly (string | Locator)[] | undefined;
}

export interface SnapHooks {
  /** Called before each capture, once the viewport is set and before the page is held still. */
  before?: ((tools: SnapHookTools) => unknown) | undefined;
  /** Called after each capture, with the page as it was. */
  after?: (() => unknown) | undefined;
}

/** Options of {@link probaraSnap}. */
export interface ProbaraSnapOptions
  extends SnapCommonOptions, SnapElementOptions, SnapHiding, SnapHooks {
  /** Elements painted over with a box, besides `data-probara-snap="blackout"` and `data-probara-snap-mask`. */
  mask?: readonly (string | Locator)[] | undefined;
  /** The part of the page to capture, in CSS pixels. */
  clip?: SnapArea | undefined;
  /** Move the mouse off the page when it is over an element. Defaults to `true`. */
  disableHover?: boolean | undefined;
  /** `css` makes one pixel of the screenshot of each CSS pixel. Defaults to `device`, as Playwright's. */
  scale?: 'css' | 'device' | undefined;
  /** Capture the ARIA snapshot of the same target too, under the same name. Defaults to `false`. */
  ariaSnapshot?: boolean | undefined;
}

/** Options of {@link probaraAriaSnapshot}. */
export interface ProbaraAriaSnapshotOptions
  extends
    Omit<SnapDetails, 'threshold' | 'diff'>,
    SnapSettling,
    SnapElementOptions,
    SnapHiding,
    SnapHooks {}

type Element = Locator | ElementHandle;

interface Capture {
  facts: SnapPageFacts;
  image?: Buffer;
  aria?: string;
}

/** What each attempt did so far. */
interface Taken {
  names: Set<string>;
  captures: number;
}

function fail(message: string): never {
  throw new TypeError(`probaraSnap(): ${message}`);
}

function isPage(target: SnapTarget): target is Page {
  return typeof (target as Partial<Page>).viewportSize === 'function';
}

function isFrame(target: SnapTarget): target is Frame {
  return typeof (target as Partial<Frame>).parentFrame === 'function';
}

function isHandle(element: Element): element is ElementHandle {
  return typeof (element as Partial<ElementHandle>).ownerFrame === 'function';
}

function filtersOf({ has, hasNot, hasText, hasNotText }: SnapElementOptions) {
  return {
    ...(has === undefined ? {} : { has }),
    ...(hasNot === undefined ? {} : { hasNot }),
    ...(hasText === undefined ? {} : { hasText }),
    ...(hasNotText === undefined ? {} : { hasNotText }),
  };
}

/** The element to capture, none for the page itself. A frame is captured whole, by its root element. */
function elementOf(target: SnapTarget, options: SnapElementOptions): Element | undefined {
  const { element } = options;
  const filters = filtersOf(options);
  const filtered = Object.keys(filters).length > 0;
  const refine = (locator: Locator) => (filtered ? locator.filter(filters) : locator);
  if (!isPage(target) && !isFrame(target)) {
    if (element !== undefined) fail('element cannot be used with a locator');
    return refine(target);
  }
  if (element === undefined) {
    if (filtered) fail('has, hasNot, hasText and hasNotText need an element');
    return isPage(target) ? undefined : target.locator(':root');
  }
  if (typeof element === 'string') return target.locator(element, filters);
  if (!isHandle(element)) return refine(element);
  if (filtered) fail('has, hasNot, hasText and hasNotText need a selector or a locator');
  return element;
}

/** The document the target is in: the page, or the frame of a frame or an element. */
async function scopeOf(target: SnapTarget, options: SnapElementOptions): Promise<Page | Frame> {
  if (isPage(target) || isFrame(target)) {
    if (options.element === undefined || typeof options.element === 'string') return target;
  }
  const element = elementOf(target, options) as Element;
  const handle = isHandle(element) ? element : await element.elementHandle();
  return (await handle.ownerFrame()) ?? fail('the element is not in a page');
}

function pageOf(target: SnapTarget): Page {
  return isPage(target) ? target : target.page();
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The browser of the page. An Electron window has none: its user agent names it. */
function browserOf(
  page: Page,
  facts: SnapPageFacts,
): Pick<SnapDescription, 'browser' | 'browserVersion'> {
  const running = attempt(() => page.context().browser());
  const electron = running == null ? /\bElectron\/(\S+)/.exec(facts.userAgent) : null;
  const browser =
    electron === null ? textOf(attempt(() => running?.browserType().name())) : 'electron';
  const browserVersion =
    electron === null ? textOf(attempt(() => running?.version())) : electron[1];
  return {
    ...(browser === undefined ? {} : { browser }),
    ...(browserVersion === undefined ? {} : { browserVersion }),
  };
}

/** What the page and the options say. The URL and the viewport are of the page, also for a frame of it. */
function describe(
  page: Page,
  options: SnapDetails,
  facts: SnapPageFacts,
): Omit<SnapDescription, 'name'> {
  const said = snapFactsOf(options, facts);
  delete said.viewport;
  delete said.url;
  const viewport: SnapSize | null = page.viewportSize();
  const url = attempt(() => snapPageUrl(page.url()));
  return {
    ...said,
    ...browserOf(page, facts),
    ...(viewport === null ? {} : { viewport: { width: viewport.width, height: viewport.height } }),
    ...(url === undefined ? {} : { url }),
  };
}

function split(targets: readonly (string | Locator)[] = []): {
  selectors: string[];
  locators: Locator[];
} {
  return {
    selectors: targets.filter((each) => typeof each === 'string'),
    locators: targets.filter((each) => typeof each !== 'string'),
  };
}

/** Holds the document still, once: the page side of the capture, and what gives the page back. */
async function hold(
  scope: Page | Frame,
  context: SnapPageContext,
  hiding: SnapHiding,
  timeoutMs: number,
): Promise<{ snap: JSHandle<SnapPage>; release: () => Promise<void> }> {
  const snap = (await scope.evaluateHandle(snapPageScript())) as JSHandle<SnapPage>;
  const release = async () => {
    // A page that closed or went elsewhere has nothing to give back.
    await snap
      .evaluate((page) => {
        page.restore();
      })
      .catch(() => undefined);
    await snap.dispose().catch(() => undefined);
  };
  try {
    await settleSnapPage(
      {
        hold: async () => {
          await snap.evaluate((page, asked) => {
            page.hold(asked);
          }, context);
          for (const how of ['hide', 'remove'] as const) {
            for (const locator of split(hiding[how]).locators) {
              const elements = await locator.elementHandles();
              await snap.evaluate(
                (page, asked) => {
                  page.conceal(asked.elements, asked.how);
                },
                { elements, how },
              );
            }
          }
        },
        pending: () => snap.evaluate((page) => page.pending()),
        fix: () =>
          snap.evaluate((page) => {
            page.fix();
          }),
        restore: () => undefined,
      },
      timeoutMs,
    );
  } catch (error) {
    await release();
    throw error;
  }
  return { snap, release };
}

const METRICS = `({
  x: window.scrollX,
  y: window.scrollY,
  width: window.innerWidth,
  height: window.innerHeight,
  page: {
    width: Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0),
    height: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
  },
})`;

/** Where the element and its padding are in the page: what Playwright clips, of the viewport when it holds it all. */
async function paddedClip(
  page: Page,
  element: Element,
  padding: NonNullable<SnapCommonOptions['padding']>,
): Promise<{ clip: SnapArea; fullPage: boolean }> {
  await element.scrollIntoViewIfNeeded();
  const box = await element.boundingBox();
  if (box === null) fail('the element to capture is not visible');
  const view = await page.evaluate<SnapArea & { page: SnapSize }>(METRICS);
  const area = snapPaddedArea(
    { ...box, x: box.x + view.x, y: box.y + view.y },
    snapPaddingOf(padding),
    { x: 0, y: 0, ...view.page },
  );
  const inView = { ...area, x: area.x - view.x, y: area.y - view.y };
  const visible =
    inView.x >= 0 &&
    inView.y >= 0 &&
    inView.x + inView.width <= view.width &&
    inView.y + inView.height <= view.height;
  return visible ? { clip: inView, fullPage: false } : { clip: area, fullPage: true };
}

async function shoot(
  page: Page,
  scope: Page | Frame,
  element: Element | undefined,
  options: ProbaraSnapOptions,
): Promise<Buffer> {
  const { stabilize, padding, clip, scale } = options;
  const carets =
    stabilize !== false && (typeof stabilize !== 'object' || stabilize.hideCarets !== false);
  const common = {
    type: 'png' as const,
    animations: options.animations ?? ('disabled' as const),
    caret: carets ? ('hide' as const) : ('initial' as const),
    mask: [...SNAP_MASK_SELECTORS, ...(options.mask ?? [])].map((each) =>
      typeof each === 'string' ? scope.locator(each) : each,
    ),
    maskColor: options.maskColor ?? SNAP_MASK_COLOR,
    ...(scale === undefined ? {} : { scale }),
  };
  if (element === undefined) {
    const fullPage = options.fullPage === true;
    return page.screenshot({ ...common, fullPage, ...(clip === undefined ? {} : { clip }) });
  }
  if (padding === undefined) return element.screenshot(common);
  return page.screenshot({ ...common, ...(await paddedClip(page, element, padding)) });
}

async function ariaOf(scope: Page | Frame, element: Element | undefined): Promise<string> {
  const target = element ?? scope.locator('body');
  if (isHandle(target)) fail('an ARIA snapshot needs a selector or a locator, not a handle');
  if (typeof (target as Partial<Locator>).ariaSnapshot !== 'function') {
    fail('an ARIA snapshot needs Playwright 1.49 or later');
  }
  return target.ariaSnapshot();
}

const HOVERED = "document.querySelector(':hover') !== null";

async function captureOnce(
  target: SnapTarget,
  options: ProbaraSnapOptions,
  wanted: { image: boolean; aria: boolean },
): Promise<Capture> {
  const page = pageOf(target);
  const timeoutMs = options.timeout ?? SETTLE_MS;
  const context: SnapPageContext = {
    fullPage: options.fullPage === true,
    viewports: options.viewports !== undefined,
    hide: split(options.hide).selectors,
    remove: split(options.remove).selectors,
    ...(options.css === undefined ? {} : { css: options.css }),
    ...(options.animations === undefined ? {} : { animations: options.animations }),
    ...(options.stabilize === undefined ? {} : { stabilize: options.stabilize }),
  };
  const still = async () => {
    const scope = await scopeOf(target, options);
    return { scope, ...(await hold(scope, context, options, timeoutMs)) };
  };

  await options.before?.({
    stabilize: async () => {
      await (await still()).release();
    },
  });
  if (options.disableHover !== false && (await page.evaluate<unknown>(HOVERED)) === true) {
    await page.mouse.move(-1, -1);
  }
  const { scope, snap, release } = await still();
  let capture: Capture;
  try {
    const element = elementOf(target, options);
    capture = {
      facts: await snap.evaluate((held) => held.facts()),
      ...(wanted.image ? { image: await shoot(page, scope, element, options) } : {}),
      ...(wanted.aria ? { aria: await ariaOf(scope, element) } : {}),
    };
  } finally {
    await release();
  }
  await options.after?.();
  return capture;
}

function checkTarget(target: SnapTarget, options: ProbaraSnapOptions): void {
  const element = elementOf(target, options);
  if (options.padding !== undefined) {
    snapPaddingOf(options.padding);
    if (element === undefined) fail('padding needs an element');
  }
  if (options.clip !== undefined && element !== undefined)
    fail('clip needs a page, not an element');
}

/** `probaraSnap` and `probaraAriaSnapshot`, bound to `testInfo()` (the running attempt). */
export function createSnapHelpers(testInfo: () => TestInfo): {
  probaraSnap: (target: SnapTarget, name: string, options?: ProbaraSnapOptions) => Promise<void>;
  probaraAriaSnapshot: (
    target: SnapTarget,
    name: string,
    options?: ProbaraAriaSnapshotOptions,
  ) => Promise<void>;
} {
  const attempts = new WeakMap<TestInfo, Taken>();

  function current(): TestInfo {
    try {
      return testInfo();
    } catch {
      throw new Error(
        'probaraSnap() only works while a test runs (in a test, a hook or a fixture)',
      );
    }
  }

  async function take(
    target: SnapTarget,
    name: string,
    options: ProbaraSnapOptions,
    wanted: { image: boolean; aria: boolean },
  ): Promise<void> {
    const info = current();
    checkSnapName(name);
    checkSnapOptions(options);
    checkTarget(target, options);
    const sizes =
      options.viewports === undefined ? [undefined] : snapViewportsOf(options.viewports);
    const page = pageOf(target);
    const original = page.viewportSize();
    if (options.viewports !== undefined && original === null) {
      fail('viewports needs a page with a viewport: this one follows its window (viewport: null)');
    }
    const taken = attempts.get(info) ?? { names: new Set<string>(), captures: 0 };
    attempts.set(info, taken);
    if (taken.names.has(name)) throw duplicateSnapName(name);
    taken.names.add(name);

    const attachments: TestInfo['attachments'] = [];
    const captureIndex = taken.captures;
    const attach = (description: SnapDescription, contentType: string, body: Buffer) => {
      attachments.push(
        {
          name: SNAP_NAME,
          contentType: SNAP_CONTENT_TYPE,
          body: Buffer.from(JSON.stringify(description)),
        },
        { name: SNAP_NAME, contentType, body },
      );
    };
    try {
      for (const size of sizes) {
        if (size !== undefined) await page.setViewportSize(size);
        const { facts, image, aria } = await captureOnce(target, options, wanted);
        const described = { name, captureIndex, ...describe(page, options, facts) };
        if (image !== undefined) attach(described, SNAP_IMAGE_CONTENT_TYPE, Buffer.from(image));
        if (aria !== undefined) {
          const description: SnapDescription = { ...described, kind: 'aria' };
          delete description.threshold;
          delete description.diff;
          attach(description, SNAP_TEXT_CONTENT_TYPE, Buffer.from(aria));
        }
      }
    } finally {
      if (options.viewports !== undefined && original !== null) {
        await page.setViewportSize(original).catch(() => undefined);
      }
    }
    taken.captures += 1;
    // `push` adds no step to Playwright's reports, and keeps each pair together.
    info.attachments.push(...attachments);
  }

  return {
    probaraSnap: (target, name, options = {}) =>
      take(target, name, options, { image: true, aria: options.ariaSnapshot === true }),
    probaraAriaSnapshot: (target, name, options = {}) =>
      take(target, name, { ...options, disableHover: false }, { image: false, aria: true }),
  };
}

const helpers = createSnapHelpers(() => test.info());

/**
 * Takes a screenshot of `target` (a page, a frame or a locator) for Probara Snap, named `name` (unique within the
 * test): `await probaraSnap(page, 'checkout')`. Before the capture it holds the page still (`stabilize`): it waits for
 * the fonts, the images and the busy elements, stops the animations and hides the caret and the scrollbars; then it
 * applies the masking (`mask`, `hide`, `remove` and the `data-probara-snap` attributes). The page is given back as it
 * was. The reporter uploads the screenshots at the end of the run.
 *
 * @throws on a name already used in the test, an invalid name or option, a call outside a test, a page that does not
 *   settle, and when Playwright cannot take the screenshot.
 */
export const { probaraSnap } = helpers;

/**
 * Captures the ARIA snapshot of `target`, the accessibility tree as YAML, without a screenshot:
 * `await probaraAriaSnapshot(page, 'checkout')`. Needs Playwright 1.49.
 *
 * @throws as {@link probaraSnap}.
 */
export const { probaraAriaSnapshot } = helpers;
