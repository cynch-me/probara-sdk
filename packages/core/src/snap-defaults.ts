/**
 * The capture options a whole run shares: what `probaraSnap` takes when a capture says nothing else. They reach the
 * tests as data, so they hold no function and no locator. Platform-neutral: no Node import, so it is part of
 * `@probara/core/browser` too.
 */
import { checkSnapOptions, snapViewportsOf, type SnapImageFormat } from './snap-options.js';
import type { ProbaraSnapOptions } from './snap-transport.js';

/** Capture options of every screenshot of a run. An option of a capture wins over its default. */
export interface SnapCaptureDefaults
  extends
    Pick<
      ProbaraSnapOptions,
      | 'animations'
      | 'css'
      | 'fullPage'
      | 'hide'
      | 'mask'
      | 'maskColor'
      | 'remove'
      | 'stabilize'
      | 'timeout'
      | 'viewports'
    >,
    SnapImageFormat {
  /** Capture the ARIA snapshot of the same target too (Playwright, and Vitest with its Playwright provider). */
  ariaSnapshot?: boolean | undefined;
  /** Move the mouse off the page when it is over an element (Playwright, and Vitest with its Playwright provider). */
  disableHover?: boolean | undefined;
  /** `css` makes one pixel of the screenshot of each CSS pixel (Playwright). */
  scale?: 'css' | 'device' | undefined;
}

const FLAGS = ['ariaSnapshot', 'disableHover', 'fullPage'];
const SELECTORS = ['hide', 'mask', 'remove'];
const OTHERS = [
  'animations',
  'css',
  'maskColor',
  'quality',
  'scale',
  'stabilize',
  'timeout',
  'type',
  'viewports',
];
const ARIA: ReadonlySet<string> = new Set([
  'animations',
  'css',
  'hide',
  'remove',
  'stabilize',
  'timeout',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSelectorList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((selector) => typeof selector === 'string' && selector.trim() !== '')
  );
}

function refusalOf(options: Record<string, unknown>): string | undefined {
  const unknown = Object.keys(options).find(
    (name) => ![...FLAGS, ...SELECTORS, ...OTHERS].includes(name),
  );
  if (unknown !== undefined) return `"${unknown}" is no capture option of a whole run`;
  const flag = FLAGS.find((name) => !['boolean', 'undefined'].includes(typeof options[name]));
  if (flag !== undefined) return `${flag} must be a boolean`;
  const list = SELECTORS.find(
    (name) => options[name] !== undefined && !isSelectorList(options[name]),
  );
  if (list !== undefined) return `${list} must be a list of CSS selectors`;
  const { maskColor, scale } = options;
  if (maskColor !== undefined && typeof maskColor !== 'string') return 'maskColor must be a text';
  return scale === undefined || scale === 'css' || scale === 'device'
    ? undefined
    : 'scale must be css or device';
}

/** What is wrong with the capture defaults of a run, or `undefined`. */
export function snapDefaultsProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return 'must be an object of capture options';
  const refusal = refusalOf(value);
  if (refusal !== undefined) return refusal;
  try {
    const { viewports } = value as SnapCaptureDefaults;
    checkSnapOptions(value);
    if (viewports !== undefined) snapViewportsOf(viewports);
    return undefined;
  } catch (error) {
    return (error as Error).message.replace(/^probaraSnap\(\): /, '');
  }
}

/** The capture defaults as the reporter handed them over, or none: whatever cannot be read is no default. */
export function parseSnapDefaults(given: unknown): SnapCaptureDefaults | undefined {
  try {
    const value: unknown = typeof given === 'string' ? JSON.parse(given) : given;
    return snapDefaultsProblem(value) === undefined ? (value as SnapCaptureDefaults) : undefined;
  } catch {
    return undefined;
  }
}

/** The defaults a capture takes: an ARIA snapshot is no image, so it takes only what holds the page still. */
export function snapDefaultsOf(
  defaults: SnapCaptureDefaults | undefined,
  kind: 'image' | 'aria',
): SnapCaptureDefaults | undefined {
  if (defaults === undefined || kind === 'image') return defaults;
  return Object.fromEntries(Object.entries(defaults).filter(([name]) => ARIA.has(name)));
}

/** `options` over `defaults`, one option at a time, and one step at a time for `stabilize`. */
export function withSnapDefaults<T extends object>(
  options: T,
  defaults: SnapCaptureDefaults | undefined,
): T {
  if (defaults === undefined) return options;
  const given = Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  );
  const { quality, ...others } = defaults;
  const { stabilize } = given;
  return {
    ...others,
    ...(quality === undefined || given['type'] !== undefined ? {} : { quality }),
    ...given,
    ...(isRecord(stabilize) && isRecord(defaults.stabilize)
      ? { stabilize: { ...defaults.stabilize, ...stabilize } }
      : {}),
  } as T;
}
