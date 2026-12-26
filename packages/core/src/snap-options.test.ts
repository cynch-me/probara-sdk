import { describe, expect, it } from 'vitest';
import {
  checkSnapOptions,
  SNAP_VIEWPORTS,
  snapPaddedArea,
  snapPaddingOf,
  snapViewportsOf,
  type SnapViewport,
} from './snap-options.js';

describe('snapViewportsOf', () => {
  it('takes sizes, preset names and presets with an orientation, in order', () => {
    expect(
      snapViewportsOf([
        { width: 800, height: 600 },
        'iphone-14-pro-max',
        { preset: 'iphone-14-pro-max', orientation: 'landscape' },
      ]),
    ).toEqual([
      { width: 800, height: 600 },
      { width: 430, height: 932 },
      { width: 932, height: 430 },
    ]);
  });

  it.each(Object.keys(SNAP_VIEWPORTS) as (keyof typeof SNAP_VIEWPORTS)[])(
    '%s is taller than wide in portrait, and wider than tall in landscape',
    (preset) => {
      const [portrait, landscape] = snapViewportsOf([
        { preset, orientation: 'portrait' },
        { preset, orientation: 'landscape' },
      ]);

      expect(portrait?.height).toBeGreaterThan(portrait?.width ?? Infinity);
      expect(landscape).toEqual({ width: portrait?.height, height: portrait?.width });
    },
  );

  it('keeps the natural shape of a preset without an orientation', () => {
    expect(snapViewportsOf(['macbook-13', { preset: 'ipad-11' }])).toEqual([
      { width: 1280, height: 800 },
      { width: 820, height: 1180 },
    ]);
  });

  it('takes a size once, since two screenshots of one size would be the same one', () => {
    expect(snapViewportsOf(['iphone-14', 'iphone-13', { width: 390, height: 844 }])).toEqual([
      { width: 390, height: 844 },
    ]);
  });

  it.each([
    [[], 'viewports must be a list with at least one viewport'],
    [['iphone-99'], '"iphone-99" is no viewport preset'],
    [['toString'], '"toString" is no viewport preset'],
    [[{ width: 0, height: 600 }], 'a viewport needs a width and a height'],
    [[{ width: 800.5, height: 600 }], 'a viewport needs a width and a height'],
    [[{ preset: 'ipad-11', orientation: 'sideways' }], 'orientation must be portrait or landscape'],
  ])('refuses %j', (viewports, message) => {
    expect(() => snapViewportsOf(viewports as SnapViewport[])).toThrow(message);
  });
});

describe('the padding of an element', () => {
  it.each([
    [8, { top: 8, right: 8, bottom: 8, left: 8 }],
    [[1, 2], { top: 1, right: 2, bottom: 1, left: 2 }],
    [[1, 2, 3], { top: 1, right: 2, bottom: 3, left: 2 }],
    [[1, 2, 3, 4], { top: 1, right: 2, bottom: 3, left: 4 }],
  ] as const)('reads %j as the CSS shorthand', (padding, sides) => {
    expect(snapPaddingOf(padding)).toEqual(sides);
  });

  it.each([[-1], [[]], [[1, 2, 3, 4, 5]], [Number.NaN], ['8px']])('refuses %j', (padding) => {
    expect(() => snapPaddingOf(padding as number)).toThrow('padding must be');
  });

  it('grows the box to whole pixels and stays inside its bounds', () => {
    const bounds = { x: 0, y: 0, width: 100, height: 100 };
    const sides = snapPaddingOf(10);

    expect(snapPaddedArea({ x: 20.4, y: 30, width: 20, height: 20 }, sides, bounds)).toEqual({
      x: 10,
      y: 20,
      width: 41,
      height: 40,
    });
    expect(snapPaddedArea({ x: 5, y: 85, width: 20, height: 10 }, sides, bounds)).toEqual({
      x: 0,
      y: 75,
      width: 35,
      height: 25,
    });
    expect(() => snapPaddedArea({ x: 500, y: 0, width: 5, height: 5 }, sides, bounds)).toThrow(
      'the element is outside of the page',
    );
  });
});

describe('checkSnapOptions', () => {
  it('takes every option of a capture', () => {
    expect(() => {
      checkSnapOptions({
        diff: { detectors: [{ colorThreshold: 0.1, minDiffArea: 'min(10px, 0.01%)' }] },
        tag: ['smoke'],
        description: 'The cart',
        locale: 'es-CO',
        baseName: ['cart', 'cart-old'],
        stabilize: { pauseGifs: false, waitForBackgroundImages: { selector: '.hero' } },
        animations: 'allow',
        timeout: 5000,
      });
      checkSnapOptions({ diff: 'tolerant', tag: 'smoke', baseName: 'cart', stabilize: false });
      checkSnapOptions({ type: 'jpeg', quality: 80 });
      checkSnapOptions({ type: 'png' });
    }).not.toThrow();
  });

  it('takes an option that was left undefined, a removed one too', () => {
    const options: object = { threshold: undefined, diff: undefined };
    expect(() => {
      checkSnapOptions(options);
    }).not.toThrow();
  });

  it.each([
    [{ threshold: 0.2 }, 'threshold is no option any more: use diff'],
    [{ diff: 'loose' }, 'diff must be strict, sensitive, standard, tolerant or relaxed'],
    [{ diff: { detectors: [] } }, 'diff must have 1 to 8 detectors'],
    [
      { diff: { detectors: [{ colorThreshold: 2, minDiffArea: '1px' }] } },
      'colorThreshold must be a number from 0 to 1',
    ],
    [
      { diff: { detectors: [{ colorThreshold: 0, minDiffArea: '1em' }] } },
      'minDiffArea must be a pixel count',
    ],
    [{ tag: [''] }, 'tag must be a non-blank text'],
    [{ locale: 'not a locale' }, 'locale must be a language tag'],
    [{ baseName: [] }, 'baseName must be a name'],
    [{ stabilize: { waitForImage: false } }, '"waitForImage" is no stabilization step'],
    [{ animations: 'paused' }, 'animations must be disabled or allow'],
    [{ type: 'bmp' }, 'type must be png or jpeg'],
    [{ type: 'jpeg', quality: 101 }, 'quality must be a whole number from 0 to 100'],
    [{ quality: 80 }, 'quality is for the type jpeg alone'],
    [{ timeout: -1 }, 'timeout must be a number of milliseconds'],
  ])('refuses %j', (options, message) => {
    expect(() => {
      checkSnapOptions(options as Parameters<typeof checkSnapOptions>[0]);
    }).toThrow(message);
  });
});
