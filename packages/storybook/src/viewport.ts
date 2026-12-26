import { SNAP_VIEWPORTS, type SnapSize } from '@probara/core/browser';
import { isRecord } from './parameters.js';

/** The page of a story whose viewport says only a part of its size. */
export const DEFAULT_VIEWPORT: SnapSize = { width: 1280, height: 720 };

/** The viewports Storybook has when its `viewport` parameter names none. */
const STORYBOOK_VIEWPORTS: Readonly<Record<string, SnapSize>> = {
  mobile1: { width: 320, height: 568 },
  mobile2: { width: 414, height: 896 },
  tablet: { width: 834, height: 1112 },
  desktop: { width: 1280, height: 1024 },
};

const FONT_SIZE = 16;

/** A CSS length in whole pixels. A share is of the default viewport. */
function pixelsOf(length: unknown, side: 'width' | 'height'): number | undefined {
  const [, amount, unit = 'px'] =
    /^(\d+(?:\.\d+)?)(px|%|vw|vh|r?em)?$/.exec(String(length).trim()) ?? [];
  if (amount === undefined) return undefined;
  const scale = {
    px: 1,
    em: FONT_SIZE,
    rem: FONT_SIZE,
    '%': DEFAULT_VIEWPORT[side] / 100,
    vw: DEFAULT_VIEWPORT.width / 100,
    vh: DEFAULT_VIEWPORT.height / 100,
  }[unit as 'px'];
  const pixels = Math.round(Number(amount) * scale);
  return pixels > 0 ? pixels : undefined;
}

function definedOf(
  parameters: Readonly<Record<string, unknown>>,
  name: string,
): SnapSize | undefined {
  const viewport = isRecord(parameters.viewport) ? parameters.viewport : {};
  const defined = viewport.options ?? viewport.viewports;
  const option = isRecord(defined) ? defined[name] : undefined;
  const styles = isRecord(option) ? option.styles : undefined;
  if (isRecord(styles)) {
    const width = pixelsOf(styles.width, 'width');
    const height = pixelsOf(styles.height, 'height');
    return width === undefined || height === undefined ? undefined : { width, height };
  }
  if (Object.hasOwn(STORYBOOK_VIEWPORTS, name)) return STORYBOOK_VIEWPORTS[name];
  if (!Object.hasOwn(SNAP_VIEWPORTS, name)) return undefined;
  const { width, height } = SNAP_VIEWPORTS[name as keyof typeof SNAP_VIEWPORTS];
  return { width, height };
}

/**
 * The size of a `viewport` global: a name, a width, or what Storybook keeps, `{ value, isRotated }`. None when it is not
 * set or reset.
 *
 * @throws on a name neither the `viewport` parameter nor Storybook nor Probara has.
 */
export function viewportOf(
  parameters: Readonly<Record<string, unknown>>,
  global: unknown,
): SnapSize | undefined {
  const { value, isRotated } = isRecord(global) ? global : { value: global, isRotated: false };
  if (value === undefined || value === null || value === '' || value === 'responsive') {
    return undefined;
  }
  if (typeof value === 'number') return { width: value, height: DEFAULT_VIEWPORT.height };
  const name = typeof value === 'string' ? value : JSON.stringify(value);
  const size = definedOf(parameters, name);
  if (size === undefined) {
    throw new TypeError(
      `no viewport named "${name}" with a width and a height: add it to parameters.viewport.options`,
    );
  }
  return isRotated === true ? { width: size.height, height: size.width } : size;
}

/**
 * The size of the default viewport of a story of Storybook 8, `viewport.defaultViewport`, turned when its
 * `defaultOrientation` is `landscape`. None when it is not set.
 *
 * @throws as {@link viewportOf} does.
 */
export function defaultViewportOf(
  parameters: Readonly<Record<string, unknown>>,
): SnapSize | undefined {
  const { defaultViewport: value, defaultOrientation } = isRecord(parameters.viewport)
    ? parameters.viewport
    : {};
  return viewportOf(parameters, { value, isRotated: defaultOrientation === 'landscape' });
}
