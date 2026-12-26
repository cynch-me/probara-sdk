/**
 * `probaraSnap(page, name)`: a screenshot for Probara Snap, taken in the worker and handed to the
 * reporter as attachments of the attempt. Like the metadata of `probara.*`, they belong to one
 * attempt, survive blob reports and `merge-reports`, and are never uploaded as result attachments.
 */
import { test } from '@playwright/test';
import { createSnapHelpers } from './snap-capture.js';

export {
  createSnapHelpers,
  type ProbaraAriaSnapshotOptions,
  type ProbaraSnapOptions,
  type SnapTarget,
} from './snap-capture.js';

const helpers = createSnapHelpers(() => test.info());

/**
 * Takes a screenshot of `target` (a page, a frame or a locator) for Probara Snap, named `name` (unique within the
 * test): `await probaraSnap(page, 'checkout')`. Before the capture it holds the page still (`stabilize`): it waits for
 * the fonts, the images and the busy elements, stops the animations and hides the caret and the scrollbars; then it
 * applies the masking (`mask`, `hide`, `remove` and the `data-probara-snap` attributes). The page is given back as it
 * was. The reporter uploads the screenshots at the end of the run. In a script, without Playwright Test, they
 * are saved in a folder (`output`, or `PROBARA_SNAP_OUTPUT`) that `probara snap upload` sends.
 *
 * @throws on a name already used in the test, an invalid name or option, a call outside a test without a folder, a page that does not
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
