/**
 * The Snap helpers for a test that runs in Node: the same exports as the browser's, so a test file shared by a Node
 * project and a browser project imports one name. A text snapshot needs no page. Node has no page to capture, so the
 * others check their arguments, say so once, and take nothing.
 */
import { createSnapPage } from '@probara/core/browser';
import { createSnapHelpers } from './browser-snap.js';
import { currentTestSlot } from './current-test-slot.js';
import { probara } from './probara.js';
import { serializeSnapshot } from './serialize-snapshot.js';

export type {
  ProbaraAriaSnapshotOptions,
  ProbaraSnapOptions,
  ProbaraTextSnapshotOptions,
} from './browser-snap.js';

const helpers = createSnapHelpers({
  current: () => currentTestSlot()?.current(),
  page: () => undefined,
  browserVersion: () => Promise.resolve(undefined),
  held: () => createSnapPage(globalThis),
  document: () => undefined,
  attach: (file) => probara.attach(file),
  aria: () => Promise.resolve(undefined),
  unhover: () => Promise.resolve(),
  unscale: () => () => undefined,
  grow: () => () => undefined,
  serialize: serializeSnapshot,
  defaults: () => undefined,
  warn: (message) => {
    console.warn(`[probara] ${message}`);
  },
});

/**
 * Takes a screenshot of the test's page for Probara Snap, in browser mode (see the browser entry of this
 * package). In a Node project it captures nothing, with one warning.
 */
export const { probaraSnap } = helpers;

/** Captures the ARIA snapshot of the test's page, in browser mode. In a Node project it captures nothing. */
export const { probaraAriaSnapshot } = helpers;

/**
 * Captures a value as text for Probara Snap: `await probaraTextSnapshot(order, { name: 'order' })`. A string is kept as it
 * is, and any other value is printed as Vitest prints it in a snapshot.
 *
 * @throws on a name already used in the test and on an invalid option.
 */
export const { probaraTextSnapshot } = helpers;
