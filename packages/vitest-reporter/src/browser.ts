/**
 * `probara.*` for a test that runs in a browser (the `browser` condition of the package's entry): the
 * same helpers, without any Node module. A browser test runs one test at a time, so the steps nest on
 * a stack of the running ones; a step started inside an async body that outlives its synchronous part
 * is not nested under its parent. Without a reporter's slot in the browser, every helper does nothing.
 * A file of `probara.attach()` is copied by the `probaraAttach` command, which the browser setup installs (V10).
 */
import { createSnapPage, parseSnapDefaults } from '@probara/core/browser';
import {
  ATTACH_COMMAND,
  browserCommandOf,
  SNAP_COMMAND,
  SNAP_TARGET_ATTRIBUTE,
  type BrowserAttachRequest,
  type BrowserSnapRequest,
} from './browser-commands.js';
import {
  BROWSER_PAGE_KEY,
  createSnapHelpers,
  SNAP_DEFAULTS_SLOT,
  type SnapBrowserPage,
} from './browser-snap.js';
import { currentTestSlot } from './current-test-slot.js';
import { serializeSnapshot } from './serialize-snapshot.js';
import {
  createProbaraHelpers,
  type Probara,
  type StageInput,
  type StageOutcome,
  type StepScope,
} from './probara-helpers.js';
export type {
  Probara,
  ProbaraAttachment,
  ProbaraStepOptions,
  ProbaraValues,
} from './probara-helpers.js';
export type {
  ProbaraAriaSnapshotOptions,
  ProbaraSnapOptions,
  ProbaraTextSnapshotOptions,
} from './browser-snap.js';

/** The steps running now, innermost last. */
const running: StepScope[] = [];

/** Ids unique within an attempt: a counter, since the browser has no UUID everywhere. */
let counter = 0;

/** The bytes of a view as base64, in chunks, so a large file does not overflow the call stack. */
function base64Of(view: ArrayBufferView): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** The request the `probaraAttach` command takes for a body: its text as it is, or its bytes in base64. */
function bodyRequestOf(body: string | ArrayBufferView): BrowserAttachRequest {
  return typeof body === 'string'
    ? { body, encoding: 'text' }
    : { body: base64Of(body), encoding: 'base64' };
}

/**
 * Copies a file, or sends a body, to the Node side: the `probaraAttach` command of this browser run. Without the browser
 * setup there is no command, and no folder: the helper says so, as it does for a run without an attachments folder.
 */
function stageInBrowser(input: StageInput): Promise<StageOutcome | undefined> {
  const attach = browserCommandOf(ATTACH_COMMAND);
  if (attach === undefined) return Promise.resolve(undefined);
  const request: BrowserAttachRequest =
    'path' in input ? { path: input.path } : bodyRequestOf(input.body);
  return attach(request).then((result) => (result === null ? undefined : (result as StageOutcome)));
}

/** The helpers of the running browser test. */
export const probara: Probara = createProbaraHelpers({
  active: () => currentTestSlot() !== undefined,
  current: () => currentTestSlot()?.current(),
  steps: {
    get: () => running.at(-1),
    run: (scope, body) => {
      running.push(scope);
      try {
        return body();
      } finally {
        running.pop();
      }
    },
  },
  now: () => performance.now(),
  newId: () => String((counter += 1)),
  stage: stageInBrowser,
});

/** Vitest's `page` of this browser, as the browser setup file left it; none without the setup. */
function pageOf(): SnapBrowserPage | undefined {
  const page: unknown = Reflect.get(globalThis, BROWSER_PAGE_KEY);
  return typeof page === 'object' && page !== null && 'screenshot' in page
    ? (page as SnapBrowserPage)
    : undefined;
}

/** The part of an element of the page this module uses. */
interface PageElement {
  readonly style: { transform: string };
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

interface PageDocument {
  readonly documentElement: unknown;
  readonly body: unknown;
  querySelector(selector: string): PageElement | null;
}

interface PageFrame {
  readonly style: Record<'width' | 'height', string>;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
}

const page = globalThis as unknown as {
  innerWidth?: number;
  innerHeight?: number;
  frameElement?: PageFrame | null;
  document?: PageDocument;
  parent?: {
    document: PageDocument;
    getComputedStyle(element: PageElement): { transform: string };
  };
};

function askProvider(request: BrowserSnapRequest): Promise<unknown> {
  return browserCommandOf(SNAP_COMMAND)?.(request) ?? Promise.resolve(null);
}

/** Asked for once: a page keeps its browser. */
let version: Promise<string | undefined> | undefined;

function browserVersion(): Promise<string | undefined> {
  version ??= askProvider({ do: 'version' }).then(
    (answer) => (typeof answer === 'string' && answer !== '' ? answer : undefined),
    () => undefined,
  );
  return version;
}

async function ariaOf(element: unknown): Promise<string | undefined> {
  const target = element as PageElement;
  const id = String((counter += 1));
  target.setAttribute(SNAP_TARGET_ATTRIBUTE, id);
  try {
    const answer = await askProvider({ do: 'aria', target: id });
    return typeof answer === 'string' ? answer : undefined;
  } finally {
    target.removeAttribute(SNAP_TARGET_ATTRIBUTE);
  }
}

/**
 * Vitest 3 and 4 shrink the frame of a test whose viewport is larger than the window (`#vitest-tester`), and the screenshot
 * with it. A page of another origin around the frame is left alone.
 */
function unscale(): () => void {
  try {
    const tester = page.parent?.document.querySelector('#vitest-tester');
    if (tester == null) return () => undefined;
    const scale = page.parent?.getComputedStyle(tester).transform ?? 'none';
    if (scale === 'none') return () => undefined;
    const bare = tester.getAttribute('style') === null;
    const before = tester.style.transform;
    tester.style.transform = 'none';
    return () => {
      tester.style.transform = before;
      if (bare) tester.removeAttribute('style');
    };
  } catch {
    return () => undefined;
  }
}

/** What overflows the frame of a test is never painted: it is grown while a capture reaches outside of it. */
function grow(sides: 'height' | 'both'): () => void {
  const frame = page.frameElement;
  if (frame == null) return () => undefined;
  const { width, height } = createSnapPage(globalThis).facts().document;
  const bare = frame.getAttribute('style') === null;
  const { width: widthBefore, height: heightBefore } = frame.style;
  if (sides === 'both' && width > (page.innerWidth ?? 0)) frame.style.width = `${width}px`;
  if (height > (page.innerHeight ?? 0)) frame.style.height = `${height}px`;
  return () => {
    frame.style.width = widthBefore;
    frame.style.height = heightBefore;
    if (bare) frame.removeAttribute('style');
  };
}

const helpers = createSnapHelpers({
  current: () => currentTestSlot()?.current(),
  page: pageOf,
  held: () => createSnapPage(globalThis),
  document: () => page.document,
  attach: (file) => probara.attach(file),
  aria: ariaOf,
  browserVersion,
  unhover: async () => {
    if (page.document?.querySelector(':hover') != null) await askProvider({ do: 'unhover' });
  },
  unscale,
  grow,
  serialize: serializeSnapshot,
  defaults: () => parseSnapDefaults(Reflect.get(globalThis, SNAP_DEFAULTS_SLOT)),
  warn: (message) => {
    console.warn(`[probara] ${message}`);
  },
});

/**
 * Takes a screenshot of the test's page for Probara Snap, named `name` (unique within the test; the titles of the test and
 * a count when unset): `await probaraSnap('checkout')`. Before the capture it holds the page still (`stabilize`): it waits
 * for the fonts, the images and the busy elements, stops the animations and hides the caret and the scrollbars; then it
 * applies the masking (`mask`, `hide`, `remove` and the `data-probara-snap` attributes). The page is given back as it was. The
 * reporter uploads the screenshots at the end of the run.
 *
 * @throws on a name already used in the test, an invalid name or option, a page that does not settle, and when the browser
 *   provider cannot take the screenshot.
 */
export const { probaraSnap } = helpers;

/**
 * Captures the ARIA snapshot of the test's page, the accessibility tree as YAML, without a screenshot:
 * `await probaraAriaSnapshot('checkout')`. It needs the Playwright provider, with Playwright 1.49.
 *
 * @throws as {@link probaraSnap}.
 */
export const { probaraAriaSnapshot } = helpers;

/**
 * Captures a value as text for Probara Snap: `await probaraTextSnapshot(order, { name: 'order' })`. A string is kept as it
 * is, and any other value, an element too, is printed as Vitest prints it in a snapshot.
 *
 * @throws on a name already used in the test and on an invalid option.
 */
export const { probaraTextSnapshot } = helpers;
