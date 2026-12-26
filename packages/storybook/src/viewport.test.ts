import { describe, expect, it } from 'vitest';
import { defaultViewportOf, viewportOf } from './viewport.js';

const DEFINED = {
  compact: { name: 'Compact', styles: { width: '600px', height: '900px' } },
  widescreen: { name: 'Widescreen', styles: { width: '1440px', height: '900px' } },
};

describe('viewportOf', () => {
  it('reads the viewports of Storybook 9 and of the versions before, the new ones first', () => {
    const compact = { width: 600, height: 900 };
    const old = { compact: { styles: { width: '1px', height: '1px' } } };
    expect(viewportOf({ viewport: { options: DEFINED } }, 'compact')).toEqual(compact);
    expect(viewportOf({ viewport: { viewports: DEFINED } }, 'compact')).toEqual(compact);
    expect(viewportOf({ viewport: { options: DEFINED, viewports: old } }, 'compact')).toEqual(
      compact,
    );
  });

  it('takes the value and the rotation Storybook keeps, or a width', () => {
    const parameters = { viewport: { options: DEFINED } };
    expect(viewportOf(parameters, { value: 'compact', isRotated: true })).toEqual({
      width: 900,
      height: 600,
    });
    expect(viewportOf({}, { value: 800 })).toEqual({ width: 800, height: 720 });
    expect(viewportOf(parameters, { value: undefined })).toBeUndefined();
    expect(() => viewportOf(parameters, 'unknown')).toThrow('no viewport named "unknown"');
  });
});

describe('defaultViewportOf', () => {
  it('reads the default viewport of a story of Storybook 8, turned when it is landscape', () => {
    const viewport = { viewports: DEFINED, defaultViewport: 'widescreen' };
    expect(defaultViewportOf({ viewport })).toEqual({ width: 1440, height: 900 });
    const turned = { ...viewport, defaultOrientation: 'landscape' };
    expect(defaultViewportOf({ viewport: turned })).toEqual({ width: 900, height: 1440 });
    expect(defaultViewportOf({ viewport: { defaultViewport: 'mobile1' } })).toEqual({
      width: 320,
      height: 568,
    });
  });

  it('is none for a story without one, or with the responsive one', () => {
    expect(defaultViewportOf({ viewport: { options: DEFINED } })).toBeUndefined();
    expect(defaultViewportOf({ viewport: { defaultViewport: 'responsive' } })).toBeUndefined();
    expect(defaultViewportOf({})).toBeUndefined();
  });
});
