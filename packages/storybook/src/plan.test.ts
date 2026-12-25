import { describe, expect, it } from 'vitest';
import type { ProbaraStoryParameters } from './parameters.js';
import {
  capturesOf,
  failureCaptureOf,
  manualCaptureOf,
  STORYBOOK_MARKUP,
  type StoryFacts,
} from './plan.js';

const FIT = {
  element: '#storybook-root',
  css: '#storybook-root { padding: 16px; width: fit-content; height: fit-content; min-height: initial; zoom: 2; }',
  canvas: { padding: [16, 16, 16, 16], ignore: STORYBOOK_MARKUP },
};
const VIEWPORTS = {
  options: {
    phone: { name: 'Phone', styles: { width: '390px', height: '844px' } },
    half: { name: 'Half', styles: { width: '50%', height: '100vh' } },
  },
};

function story(probara?: unknown, more: Partial<StoryFacts> = {}): StoryFacts {
  return {
    id: 'button--primary',
    title: 'Button',
    name: 'Primary',
    tags: ['autodocs'],
    play: false,
    globals: { theme: 'light' },
    parameters: { viewport: VIEWPORTS, ...(probara === undefined ? {} : { probara }) },
    ...more,
  };
}

function plan(probara?: unknown, defaults?: ProbaraStoryParameters, more?: Partial<StoryFacts>) {
  return capturesOf(story(probara, more), { root: '#storybook-root', defaults });
}

describe('capturesOf', () => {
  it('takes one screenshot named by the story id, fitted to its content', () => {
    expect(plan()).toEqual([
      {
        name: 'button--primary',
        globals: { theme: 'light' },
        options: {
          ...FIT,
          stabilize: { waitForAriaBusy: false },
          story: {
            id: 'button--primary',
            title: 'Button',
            name: 'Primary',
            tags: ['autodocs'],
            play: false,
          },
          sdk: { name: '@probara/storybook', version: expect.any(String) as string },
        },
      },
    ]);
  });

  it('takes one screenshot per mode, with its globals over the ones of the story, its viewport and its own options', () => {
    const captures = plan({
      diff: 'sensitive',
      hide: ['.clock'],
      modes: {
        dark: { theme: 'dark', probara: { colorScheme: 'dark', diff: 'relaxed' } },
        phone: { viewport: 'phone' },
        old: { theme: 'old', disabled: true },
      },
    });

    expect(
      captures.map(({ name, mode, globals, viewport, media, options }) => [
        name,
        mode,
        globals,
        viewport,
        media,
        options.diff,
        options.hide,
        options.story?.mode,
      ]),
    ).toEqual([
      [
        'button--primary [dark]',
        'dark',
        { theme: 'dark' },
        undefined,
        { colorScheme: 'dark' },
        'relaxed',
        ['.clock'],
        'dark',
      ],
      [
        'button--primary [phone]',
        'phone',
        { theme: 'light', viewport: 'phone' },
        { width: 390, height: 844 },
        undefined,
        'sensitive',
        ['.clock'],
        'phone',
      ],
    ]);
  });

  it('takes nothing of a disabled story, and nothing when every mode is disabled', () => {
    expect(plan({ disable: true })).toEqual([]);
    expect(plan({ modes: { dark: { disabled: true } } })).toEqual([]);
    expect(plan(undefined, { disable: true })).toEqual([]);
    expect(plan({ disable: false }, { disable: true })).toHaveLength(1);
  });

  it('reads the modes, the viewports and the disabling of parameters.chromatic, under the ones of probara', () => {
    const taken = (chromatic: unknown, probara?: unknown) =>
      capturesOf(story(undefined, { parameters: { viewport: VIEWPORTS, chromatic, probara } }), {
        root: '#storybook-root',
      }).map(({ name, globals, viewport, options }) => [
        name.replace('button--primary', ''),
        globals.theme,
        viewport?.width,
        options.viewports,
        options.diff,
      ]);
    const modes = {
      dark: { theme: 'dark' },
      phone: { viewport: 'phone' },
      wide: { viewport: 1600 },
      old: { theme: 'old', disable: true },
    };

    expect(taken({ modes, delay: 300, diffThreshold: 0.2 }, { diff: 'strict' })).toEqual([
      [' [dark]', 'dark', undefined, undefined, 'strict'],
      [' [phone]', 'light', 390, undefined, 'strict'],
      [' [wide]', 'light', 1600, undefined, 'strict'],
    ]);
    expect(
      taken({
        modes: { 'dark [beta]': { theme: 'dark' }, none: null, wrong: 7, ' ': { theme: 'blank' } },
        viewports: [0, -1, Number.NaN, '320', null, 390.4],
      }),
    ).toEqual([[' [dark (beta)]', 'dark', undefined, [{ width: 390, height: 720 }], undefined]]);
    expect(taken(null)).toHaveLength(1);
    expect(taken({ modes: null, viewports: null, disable: 'no' })).toHaveLength(1);
    expect(taken({ modes: { none: null } })).toHaveLength(1);
    expect(taken({ viewports: [320, 1200] })).toEqual([
      [
        '',
        'light',
        undefined,
        [
          { width: 320, height: 720 },
          { width: 1200, height: 720 },
        ],
        undefined,
      ],
    ]);
    expect(taken({ disableSnapshot: true })).toEqual([]);
    expect(taken({ disable: true })).toEqual([]);
    expect(taken({ disable: true, modes }, { disable: false, modes: { day: {} } })).toHaveLength(1);
  });

  it('takes nothing of a story that is only shown in docs', () => {
    expect(
      capturesOf(story(undefined, { parameters: { docsOnly: true } }), { root: 'body' }),
    ).toEqual([]);
  });

  it('keeps the stories of the tags included, without the excluded ones', () => {
    const ids = (tags: { include?: string[]; exclude?: string[] }) =>
      ['visual', 'wip'].flatMap((tag) =>
        capturesOf(story(undefined, { id: tag, tags: ['test', tag] }), { root: 'body', tags }).map(
          ({ name }) => name,
        ),
      );

    expect(ids({ include: ['visual'] })).toEqual(['visual']);
    expect(ids({ exclude: ['wip'] })).toEqual(['visual']);
    expect(ids({ include: ['test'], exclude: ['visual'] })).toEqual(['wip']);
  });

  it.each([
    ['its own padding and zoom', { padding: 8, zoom: 1 }, 'padding: 8px', 'zoom: 1'],
    ['the default of the one left out', { padding: [4, 12] }, 'padding: 4px 12px', 'zoom: 2'],
  ])('fits a story with %s', (_, fitToContent, padding, zoom) => {
    const css = plan({ fitToContent, css: '.a { color: red; }' })[0]?.options.css;

    expect(css).toContain(padding);
    expect(css).toContain(zoom);
    expect(css).toContain('.a { color: red; }');
  });

  it('captures the whole page of a story that is not fitted, or the viewport when asked', () => {
    const [whole] = plan({ fitToContent: false });
    const [viewport] = plan({ fitToContent: false, fullPage: false });
    const [asked] = plan({ fullPage: true });

    expect(whole?.options).toMatchObject({ fullPage: true });
    expect(whole?.options).not.toHaveProperty('element');
    expect(whole?.options).not.toHaveProperty('css');
    expect(viewport?.options).toMatchObject({ fullPage: false });
    expect(asked?.options).toMatchObject({ fullPage: true });
    expect(asked?.options).not.toHaveProperty('element');
  });

  it('puts the parameters of the story over the defaults, one setting at a time', () => {
    const [capture] = plan(
      { fitToContent: { zoom: 1 }, stabilize: { pauseGifs: false }, diff: 'strict' },
      {
        fitToContent: { padding: 0 },
        stabilize: { waitForImages: false },
        diff: 'relaxed',
        tag: 'ui',
      },
    );

    expect(capture?.options).toMatchObject({
      css: expect.stringMatching(/padding: 0px;.*zoom: 1;/) as string,
      stabilize: { waitForAriaBusy: false, waitForImages: false, pauseGifs: false },
      diff: 'strict',
      tag: 'ui',
    });
  });

  it('takes the image type of a story without the quality of another one', () => {
    const jpeg = { type: 'jpeg', quality: 80 } as const;
    expect(plan({}, jpeg)[0]?.options).toMatchObject(jpeg);
    expect(plan({ quality: 60, type: 'jpeg' }, jpeg)[0]?.options).toMatchObject({ quality: 60 });
    const [png] = plan({ type: 'png' }, jpeg);
    expect(png?.options.type).toBe('png');
    expect(png?.options).not.toHaveProperty('quality');
  });

  it('takes an option set to undefined as one that is not there', () => {
    const unset = { threshold: undefined };
    expect(plan({ ...unset, modes: { dark: { probara: unset } } })).toHaveLength(1);
  });

  it('takes the viewports in every mode that sets none', () => {
    const viewports = [{ width: 320, height: 500 }, 'iphone-14'];
    const captures = plan({
      viewports,
      modes: { dark: { theme: 'dark' }, phone: { viewport: 'phone' } },
    });

    expect(captures.map(({ options }) => options.viewports)).toEqual([viewports, undefined]);
  });

  it('compares a renamed story with the names of its former id, in each mode', () => {
    const captures = plan({ baseName: ['btn--primary', 'old--primary'], modes: { dark: {} } });

    expect(captures[0]?.options.baseName).toEqual(['btn--primary [dark]', 'old--primary [dark]']);
    expect(plan({ baseName: 'btn--primary' })[0]?.options.baseName).toEqual(['btn--primary']);
  });

  it.each([
    [{ mode: {} }, 'parameters.probara: "mode" is no option'],
    [{ threshold: 0.2 }, 'threshold is no option any more: use diff'],
    [
      { modes: { dark: { probara: { threshold: 0.2 } } } },
      'threshold is no option any more: use diff',
    ],
    [{ modes: { dark: 'dark' } }, 'the mode "dark" must be an object of globals'],
    [{ modes: { dark: { probara: { modes: {} } } } }, '"modes" is no option of a mode'],
    [{ modes: { 'a]': {} } }, 'the name of a mode'],
    [{ modes: { x: { viewport: 'watch' } } }, 'no viewport named "watch"'],
    [{ fitToContent: { padding: -1 } }, 'padding must be a number from 0'],
    [{ fitToContent: { zoom: 0 } }, 'zoom must be a number above 0'],
    [{ colorScheme: 'sepia' }, 'colorScheme must be light or dark'],
  ])('refuses %j, naming the story', (probara, message) => {
    expect(() => plan(probara)).toThrow(message);
    expect(() => plan(probara)).toThrow('button--primary');
  });
});

describe('the viewport of a mode', () => {
  const sizeOf = (viewport: unknown, parameters = {}) =>
    capturesOf(
      story(undefined, {
        parameters: { viewport: VIEWPORTS, ...parameters, probara: { modes: { m: { viewport } } } },
      }),
      { root: 'body' },
    )[0]?.viewport;

  it('is a name of the viewport parameter, turned or not, or one that Storybook brings', () => {
    expect(sizeOf('phone')).toEqual({ width: 390, height: 844 });
    expect(sizeOf({ value: 'phone', isRotated: true })).toEqual({ width: 844, height: 390 });
    expect(sizeOf('mobile1')).toEqual({ width: 320, height: 568 });
    expect(sizeOf('phone', { viewport: { viewports: VIEWPORTS.options } })).toEqual({
      width: 390,
      height: 844,
    });
  });

  it('is a width, a device of Probara or a share of the default size', () => {
    expect(sizeOf(500)).toEqual({ width: 500, height: 720 });
    expect(sizeOf('iphone-14')).toEqual({ width: 390, height: 844 });
    expect(sizeOf('half')).toEqual({ width: 640, height: 720 });
  });

  it('is the one of the story when it is reset', () => {
    expect(sizeOf({ value: undefined, isRotated: false })).toBeUndefined();
  });
});

describe('manualCaptureOf', () => {
  const settings = { root: 'body' };

  it('names a capture of a play function by the story, and the mode it runs in', () => {
    const facts = story({ tag: 'ui', baseName: 'btn--primary', modes: { dark: {} } });

    expect(
      manualCaptureOf(facts, settings, {
        name: 'open',
        mode: 'dark',
        options: { diff: 'tolerant' },
      }),
    ).toMatchObject({
      name: 'button--primary/open [dark]',
      options: { diff: 'tolerant', tag: 'ui', baseName: ['btn--primary/open [dark]'] },
    });
    expect(manualCaptureOf(story(), settings, { name: 'open' })?.name).toBe('button--primary/open');
  });

  it('is left out of the first render of a story with modes, and of a disabled story', () => {
    expect(
      manualCaptureOf(story({ modes: { dark: {} } }), settings, { name: 'open' }),
    ).toBeUndefined();
    expect(manualCaptureOf(story({ disable: true }), settings, { name: 'open' })).toBeUndefined();
  });

  it('takes the element it is given instead of the fitted story', () => {
    const capture = manualCaptureOf(story({ css: '.a {}' }), settings, {
      name: 'menu',
      options: { element: '[role=menu]', padding: 8 },
    });

    expect(capture?.options).toMatchObject({ element: '[role=menu]', padding: 8, css: '.a {}' });
  });
});

describe('failureCaptureOf', () => {
  const failure = (probara?: unknown, tags?: { exclude: string[] }) =>
    failureCaptureOf(story(probara), { root: '#storybook-root', tags });

  it('takes the whole page once, whatever the modes and the options of the story are', () => {
    expect(failure({ modes: { dark: {}, light: {} }, hide: ['.clock'], diff: 'strict' })).toEqual({
      name: 'button--primary (failed)',
      options: {
        fullPage: true,
        stabilize: false,
        failure: true,
        story: {
          id: 'button--primary',
          title: 'Button',
          name: 'Primary',
          tags: ['autodocs'],
          play: false,
        },
        sdk: { name: '@probara/storybook', version: expect.any(String) as string },
      },
    });
  });

  it('takes none of a story that is not captured', () => {
    expect(failure({ disable: true })).toBeUndefined();
    expect(failure({}, { exclude: ['autodocs'] })).toBeUndefined();
  });
});
