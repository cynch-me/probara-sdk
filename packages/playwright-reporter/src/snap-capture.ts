/**
 * What takes a screenshot of a Playwright page for Probara Snap, apart from Playwright Test: it hands each one over as
 * two attachments of the running attempt, a description ({@link SNAP_CONTENT_TYPE}) followed by its image
 * ({@link SNAP_IMAGE_CONTENT_TYPE}) or its text. `@probara/playwright-reporter/capture` for the packages of Probara that
 * drive a page with another runner.
 */
import type { ElementHandle, Frame, JSHandle, Locator, Page, TestInfo } from '@playwright/test';
import {
  checkSnapName,
  checkSnapOptions,
  duplicateSnapName,
  hiddenSnapElement,
  parseSnapDefaults,
  saveSnapCaptures,
  SNAP_CONTENT_TYPE,
  SNAP_IMAGE_CONTENT_TYPE,
  SNAP_MASK_COLOR,
  SNAP_MASK_SELECTORS,
  SNAP_NAME,
  SNAP_TEXT_CONTENT_TYPE,
  settleSnapPage,
  snapCapturesOf,
  snapDefaultsOf,
  snapFactsOf,
  snapPaddedArea,
  snapPaddingOf,
  snapPageScript,
  snapPageUrl,
  snapViewportsOf,
  waitForSnapLook,
  withSnapDefaults,
  type SnapArea,
  type SnapCommonOptions,
  type SnapDescription,
  type SnapDetails,
  type SnapHookTools,
  type SnapImageFormat,
  type SnapLook,
  type SnapOrigin,
  type SnapPage,
  type SnapPageContext,
  type SnapPageFacts,
  type SnapSettling,
  type SnapSize,
} from '@probara/core';
import { VERSION } from './version.js';

/** How long a page has to settle when `timeout` is unset. */
const SETTLE_MS = 10_000;
const SDK = { name: '@probara/playwright-reporter', version: VERSION };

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

/** Where a capture goes when no reporter takes it. */
export interface SnapSaving {
  /**
   * Save the capture in this folder, with what is said of it, instead of handing it to the reporter: `probara snap upload`
   * sends the folder. Works in a script, without Playwright Test, where it defaults to `PROBARA_SNAP_OUTPUT`.
   */
  output?: string | undefined;
}

export interface SnapHooks {
  /** Called before each capture, once the viewport is set and before the page is held still. */
  before?: ((tools: SnapHookTools) => unknown) | undefined;
  /** Called after each capture, with the page as it was. */
  after?: (() => unknown) | undefined;
}

/** Options of {@link probaraSnap}. */
export interface ProbaraSnapOptions
  extends
    SnapCommonOptions,
    SnapImageFormat,
    SnapElementOptions,
    SnapHiding,
    SnapHooks,
    SnapSaving {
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
    Omit<SnapDetails, 'diff'>,
    SnapSettling,
    SnapElementOptions,
    SnapHiding,
    SnapHooks,
    SnapSaving {}

type Element = Locator | ElementHandle;

interface Capture {
  facts: SnapPageFacts;
  image?: Buffer;
  aria?: string;
}

/** What holds the attachments of the running attempt, such as `test.info()`. */
export type SnapAttempt = Pick<TestInfo, 'attachments'>;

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
async function scopeOf(
  target: SnapTarget,
  options: SnapElementOptions,
  timeout: number,
): Promise<Page | Frame> {
  if (isPage(target) || isFrame(target)) {
    if (options.element === undefined || typeof options.element === 'string') return target;
  }
  const element = elementOf(target, options) as Element;
  const handle = isHandle(element)
    ? element
    : await element.elementHandle({ timeout }).catch((error: unknown) => {
        if (isTimeout(error)) return fail(`no element matches "${String(element)}"`);
        throw error;
      });
  return (await handle.ownerFrame()) ?? fail('the element is not in a page');
}

/** By its name: under Jest, the errors of Playwright are of another realm. */
function isTimeout(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === 'TimeoutError';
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

/** The size of the page: its viewport, else the one of its window, as Electron and `viewport: null` have. */
async function sizeOf(page: Page): Promise<SnapSize | undefined> {
  const viewport = page.viewportSize();
  if (viewport !== null) return { width: viewport.width, height: viewport.height };
  return page
    .evaluate<SnapSize>('({ width: innerWidth, height: innerHeight })')
    .catch(() => undefined);
}

/** What the page and the options say. The URL and the viewport are of the page, also for a frame of it. */
async function describe(
  page: Page,
  options: SnapDetails,
  facts: SnapPageFacts,
): Promise<Omit<SnapDescription, 'name'>> {
  const said = snapFactsOf(options, facts);
  delete said.viewport;
  delete said.url;
  const viewport = await sizeOf(page);
  const url = attempt(() => snapPageUrl(page.url()));
  return {
    ...said,
    ...browserOf(page, facts),
    ...(viewport === undefined ? {} : { viewport }),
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

/** How the element shows, once it does: a picture of one nobody sees would be empty. */
async function lookOf(
  snap: JSHandle<SnapPage>,
  element: Element,
  options: ProbaraSnapOptions,
): Promise<{ look: SnapLook; handle: ElementHandle }> {
  const timeout = options.timeout ?? SETTLE_MS;
  const selector =
    typeof options.element === 'string' ? options.element : String(element as unknown);
  const { canvas } = options as SnapOrigin;
  const deadline = Date.now() + timeout;
  const found = await waitForSnapLook(async () => {
    let handle: ElementHandle;
    try {
      handle = isHandle(element)
        ? element
        : await element.elementHandle({ timeout: Math.max(1, deadline - Date.now()) });
    } catch (error) {
      if (!isTimeout(error)) throw error;
      if (!isHandle(element) && (await element.count()) > 0) return undefined;
      return fail(`no element matches "${selector}"`);
    }
    const look = await snap.evaluate(
      (page, asked) => page.look(asked.element, asked.canvas) ?? null,
      { element: handle, canvas },
    );
    return look === null ? undefined : { look, handle };
  }, timeout);
  if (found === undefined) throw hiddenSnapElement(selector);
  return found;
}

async function shoot(
  page: Page,
  { scope, snap }: { scope: Page | Frame; snap: JSHandle<SnapPage> },
  element: Element | undefined,
  options: ProbaraSnapOptions,
): Promise<Buffer> {
  const { stabilize, padding, clip, scale, type = 'png', quality } = options;
  const carets =
    stabilize !== false && (typeof stabilize !== 'object' || stabilize.hideCarets !== false);
  const common = {
    type,
    ...(quality === undefined ? {} : { quality }),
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
  const { look, handle } = await lookOf(snap, element, options);
  if (look === 'content') {
    const { top, right, bottom, left } = snapPaddingOf(padding ?? 0);
    const { canvas } = options as SnapOrigin;
    const box = await snap.evaluateHandle((page, asked) => page.frame(asked) as object, {
      element: handle,
      canvas,
      padding: [top, right, bottom, left],
    });
    return (box as unknown as ElementHandle).screenshot(common);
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
    const scope = await scopeOf(target, options, timeoutMs);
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
      ...(wanted.image ? { image: await shoot(page, { scope, snap }, element, options) } : {}),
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

/** `probaraSnap` and `probaraAriaSnapshot`, bound to `running()`: the running attempt. It throws outside of a test. */
export function createSnapHelpers(running: () => SnapAttempt): {
  probaraSnap: (target: SnapTarget, name: string, options?: ProbaraSnapOptions) => Promise<void>;
  probaraAriaSnapshot: (
    target: SnapTarget,
    name: string,
    options?: ProbaraAriaSnapshotOptions,
  ) => Promise<void>;
} {
  const attempts = new WeakMap<SnapAttempt, Taken>();

  /** The folder a capture is saved in, or the running attempt that takes it. */
  function destinationOf({ output }: SnapSaving): { folder: string } | { info: SnapAttempt } {
    if (output !== undefined) return { folder: output };
    const info = attempt(running);
    if (info !== undefined) return { info };
    const folder = textOf(process.env['PROBARA_SNAP_OUTPUT']?.trim());
    if (folder !== undefined) return { folder };
    throw new Error(
      'probaraSnap() only works while a test runs (in a test, a hook or a fixture), or with a folder to save in: output, or PROBARA_SNAP_OUTPUT',
    );
  }

  async function take(
    target: SnapTarget,
    name: string,
    given: ProbaraSnapOptions,
    kind: 'image' | 'aria',
  ): Promise<void> {
    const destination = destinationOf(given);
    const options = !('story' in given)
      ? withSnapDefaults(
          given,
          snapDefaultsOf(parseSnapDefaults(process.env['PROBARA_SNAP_DEFAULTS']), kind),
        )
      : given;
    const wanted = {
      image: kind === 'image',
      aria: kind === 'aria' || options.ariaSnapshot === true,
    };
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
    const nothing = { names: new Set<string>(), captures: 0 };
    const taken = 'info' in destination ? (attempts.get(destination.info) ?? nothing) : nothing;
    if ('info' in destination) attempts.set(destination.info, taken);
    if (taken.names.has(name)) throw duplicateSnapName(name);
    taken.names.add(name);

    const attachments: SnapAttempt['attachments'] = [];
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
        const described = { name, captureIndex, ...(await describe(page, options, facts)) };
        if (image !== undefined) attach(described, SNAP_IMAGE_CONTENT_TYPE, Buffer.from(image));
        if (aria !== undefined) {
          const description: SnapDescription = {
            ...described,
            kind: 'aria',
            ...(image === undefined ? {} : { parentName: name }),
          };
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
    if ('folder' in destination) {
      const captures = snapCapturesOf(attachments, {});
      for (const capture of captures) delete capture.test;
      await saveSnapCaptures(destination.folder, captures, SDK);
      return;
    }
    // `push` adds no step to Playwright's reports, and keeps each pair together.
    destination.info.attachments.push(...attachments);
  }

  return {
    probaraSnap: (target, name, options = {}) => take(target, name, options, 'image'),
    probaraAriaSnapshot: (target, name, options = {}) =>
      take(target, name, { ...options, disableHover: false }, 'aria'),
  };
}
