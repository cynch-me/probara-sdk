import {
  SNAP_CONTENT_TYPE,
  SNAP_IMAGE_CONTENT_TYPE,
  SNAP_NAME,
  SNAP_TEXT_CONTENT_TYPE,
  type SnapCaptureDefaults,
  type SnapDescription,
  type SnapPage,
} from '@probara/core';
import { describe, expect, it } from 'vitest';
import { createSnapHelpers, NOT_IN_BROWSER, type SnapBrowserPage } from './browser-snap.js';
import type { CurrentTest, RunningTest } from './current-test-slot.js';

const PNG = btoa('\u0089PNG');
const ROOT = { tag: 'html' };
const BUTTON = { tag: 'button' };
const HIDDEN = { tag: 'i' };
const ABSOLUTE = { tag: 'b' };

function harness({
  url = 'about:blank',
  defaults,
  version,
}: { url?: string; defaults?: SnapCaptureDefaults; version?: string } = {}) {
  const suite = { name: 'cart', suite: { name: 'cart.test.ts', filepath: '/work/cart.test.ts' } };
  const test: RunningTest = { name: 'renders', suite, meta: {}, result: { retryCount: 0 } };
  const attached: { name: string; body: string | Uint8Array; contentType: string }[] = [];
  const warnings: string[] = [];
  const calls: [string, unknown?][] = [];
  const formats: unknown[] = [];
  let size = { width: 414, height: 896 };
  let current: CurrentTest | undefined = { test, exact: false };
  let page: SnapBrowserPage | undefined = {
    screenshot: (options) => {
      calls.push(['screenshot', options.element]);
      const { type, quality } = options;
      formats.push({ type, quality });
      return Promise.resolve(PNG);
    },
    viewport: (width, height) => {
      calls.push(['viewport', [width, height]]);
      size = { width, height };
      return Promise.resolve();
    },
  };
  const held: SnapPage = {
    hold: (context) => {
      calls.push(['hold', context]);
    },
    pending: () => [],
    fix: () => undefined,
    conceal: () => undefined,
    cover: (targets, color) => {
      calls.push(['cover', [targets, color]]);
    },
    frame: (target) => ({ frame: target }),
    look: (element) =>
      element === HIDDEN ? undefined : element === ABSOLUTE ? 'content' : 'itself',
    facts: () => ({
      viewport: size,
      document: { width: 414, height: 1400 },
      colorMode: 'dark',
      mediaType: 'screen',
      url,
      userAgent: '',
    }),
    restore: () => {
      calls.push(['restore']);
    },
  };
  const helpers = createSnapHelpers({
    current: () => current,
    page: () => page,
    held: () => held,
    document: () => ({
      documentElement: ROOT,
      body: { tag: 'body' },
      querySelector: (selector) =>
        selector === 'button' ? BUTTON : selector === '.hidden' ? HIDDEN : null,
    }),
    attach: (file) => {
      attached.push(file);
      return Promise.resolve();
    },
    aria: () => Promise.resolve('- button "Pay"'),
    unhover: () => Promise.resolve(),
    browserVersion: () => Promise.resolve(version),
    unscale: () => () => undefined,
    grow: (sides) => {
      calls.push(['grow', sides]);
      return () => calls.push(['shrink']);
    },
    serialize: (content) => JSON.stringify(content),
    warn: (message) => warnings.push(message),
    defaults: () => defaults,
  });
  return {
    ...helpers,
    test,
    attached,
    descriptions: () =>
      attached
        .filter(({ contentType }) => contentType === SNAP_CONTENT_TYPE)
        .map(({ body }) => JSON.parse(body as string) as SnapDescription),
    warnings,
    calls,
    formats,
    of: (name: string) => calls.filter(([method]) => method === name).map(([, value]) => value),
    outside: () => {
      current = undefined;
    },
    noPage: () => {
      page = undefined;
    },
  };
}

describe('probaraSnap in a browser', () => {
  it('hands the reporter a description and its PNG, with the viewport, the color mode and the comparison', async () => {
    const { probaraSnap, attached, descriptions } = harness();

    await probaraSnap('cart', { diff: 'sensitive' });

    expect(attached.map(({ name, contentType }) => [name, contentType])).toEqual([
      [SNAP_NAME, SNAP_CONTENT_TYPE],
      [SNAP_NAME, SNAP_IMAGE_CONTENT_TYPE],
    ]);
    expect(descriptions()).toEqual([
      {
        name: 'cart',
        captureIndex: 0,
        viewport: { width: 414, height: 896 },
        document: { width: 414, height: 1400 },
        colorMode: 'dark',
        mediaType: 'screen',
        diff: 'sensitive',
      },
    ]);
    expect([...(attached[1]?.body as Uint8Array)].slice(1, 4)).toEqual([0x50, 0x4e, 0x47]);
  });

  it('says the version of the browser, when the provider knows it', async () => {
    const { probaraSnap, probaraAriaSnapshot, descriptions } = harness({
      version: '141.0.7390.37',
    });

    await probaraSnap('cart');
    await probaraAriaSnapshot('tree');

    expect(descriptions().map(({ browserVersion }) => browserVersion)).toEqual([
      '141.0.7390.37',
      '141.0.7390.37',
    ]);
  });

  it('takes the capture defaults of the run, under its own options, and not for a story', async () => {
    const defaults = { hide: ['.clock'], css: 'a {}', maskColor: 'black', type: 'jpeg' } as const;
    const { probaraSnap, probaraAriaSnapshot, of, formats } = harness({ defaults });

    await probaraSnap('cart', { css: 'b {}' });
    await probaraAriaSnapshot('tree');
    await probaraSnap('story', { story: { id: 'button--primary' } } as object);

    expect(of('hold')).toMatchObject([
      { hide: ['.clock'], css: 'b {}' },
      { hide: ['.clock'], css: 'a {}' },
      { viewports: false },
    ]);
    expect(of('hold')[2]).not.toHaveProperty('hide');
    expect(of('cover').map((given) => (given as unknown[])[1])).toEqual(['black', '#FF00FF']);
    expect(formats.map((format) => (format as { type?: string }).type)).toEqual([
      'jpeg',
      undefined,
    ]);
  });

  it('refuses an element that is hidden, by its selector, and gives the page back', async () => {
    const { probaraSnap, probaraAriaSnapshot, attached, calls } = harness();
    const reason = 'the element ".hidden" is hidden or has no size';

    await expect(
      probaraSnap('selector', { element: '.hidden', padding: 4, timeout: 1 }),
    ).rejects.toThrow(reason);
    await expect(
      probaraSnap('locator', {
        element: { selector: '.hidden', element: () => HIDDEN },
        timeout: 1,
      }),
    ).rejects.toThrow(reason);

    expect(attached).toEqual([]);
    expect(calls.at(-1)).toEqual(['restore']);
    await probaraAriaSnapshot('tree', { element: '.hidden' });
    expect(attached).toHaveLength(2);
  });

  it('waits for the element to be there and to show, and frames one seen by its content alone', async () => {
    const { probaraSnap, of } = harness();
    const later: unknown[] = [undefined, HIDDEN, ABSOLUTE];
    const canvas = { padding: 4, ignore: '.chrome' };
    await probaraSnap('menu', {
      element: {
        element: () => {
          if (later[0] === undefined && later.length === 3) {
            later.shift();
            throw new TypeError('not there yet');
          }
          return later.length > 1 ? later.shift() : later[0];
        },
      },
      canvas,
    } as object);

    expect(of('screenshot')).toEqual([
      { frame: { element: ABSOLUTE, padding: [0, 0, 0, 0], canvas } },
    ]);
    await expect(probaraSnap('missing', { element: '.gone', timeout: 1 })).rejects.toThrow(
      'no element matches ".gone"',
    );
  });

  it('describes the page of an http or https URL, and leaves out any other', async () => {
    const http = harness({ url: 'http://localhost:63315/cart' });
    const blank = harness();

    await http.probaraSnap('cart');
    await blank.probaraSnap('cart');

    expect(http.descriptions()[0]?.url).toBe('http://localhost:63315/cart');
    expect(blank.descriptions()[0]).not.toHaveProperty('url');
  });

  it('holds the page still and masks it while it captures, and gives the page back', async () => {
    const { probaraSnap, calls } = harness();

    await probaraSnap('cart', { mask: ['.price'], maskColor: 'black', hide: ['.clock'] });

    expect(calls.map(([method]) => method)).toEqual(['hold', 'cover', 'screenshot', 'restore']);
    expect(calls[0]?.[1]).toMatchObject({ hide: ['.clock'], viewports: false });
    expect(calls[1]?.[1]).toEqual([
      ['[data-probara-snap="blackout"]', '[data-probara-snap-mask]', '.price'],
      'black',
    ]);
  });

  it('calls the hooks around each capture, the last one with the page as it was', async () => {
    const { probaraSnap, calls } = harness();
    const hook = (name: string) => () => calls.push([name]);

    await probaraSnap('cart', { before: hook('before'), after: hook('after') });

    expect(calls.map(([method]) => method)).toEqual([
      'before',
      'hold',
      'cover',
      'screenshot',
      'restore',
      'after',
    ]);
  });

  it('captures the viewport, the whole document, an element, an element with its padding, or a part of the page', async () => {
    const { probaraSnap, of } = harness();
    const clip = { x: 1, y: 2, width: 3, height: 4 };

    await probaraSnap('viewport');
    await probaraSnap('whole', { fullPage: true });
    await probaraSnap('selector', { element: 'button' });
    await probaraSnap('locator', { element: { element: () => BUTTON } });
    await probaraSnap('padded', { element: 'button', padding: [1, 2] });
    await probaraSnap('clipped', { clip });

    expect(of('screenshot')).toEqual([
      undefined,
      ROOT,
      BUTTON,
      BUTTON,
      { frame: { element: BUTTON, padding: [1, 2, 1, 2] } },
      { frame: { area: clip } },
    ]);
    expect(of('grow')).toEqual(['height', 'both', 'both', 'both', 'both']);
    expect(of('shrink')).toHaveLength(5);
    await expect(probaraSnap('missing', { element: '.none', timeout: 1 })).rejects.toThrow(
      'no element matches ".none"',
    );
    await expect(probaraSnap('pad', { padding: 1 })).rejects.toThrow('padding needs an element');
  });

  it('takes each viewport under one name and gives the page its size back', async () => {
    const { probaraSnap, of, descriptions } = harness();

    await probaraSnap('cart', { viewports: ['iphone-14', { width: 800, height: 600 }] });

    expect(of('viewport')).toEqual([
      [390, 844],
      [800, 600],
      [414, 896],
    ]);
    expect(
      descriptions().map(({ name, viewport, captureIndex }) => [
        name,
        viewport?.width,
        captureIndex,
      ]),
    ).toEqual([
      ['cart', 390, 0],
      ['cart', 800, 0],
    ]);
  });

  it('names a screenshot after its test when it is given no name, and counts them', async () => {
    const { probaraSnap, test, descriptions } = harness();

    await probaraSnap();
    await probaraSnap(undefined, { fullPage: true });
    test.result = { retryCount: 1 };
    await probaraSnap();

    expect(descriptions().map(({ name }) => name)).toEqual([
      'cart > renders 1',
      'cart > renders 2',
      'cart > renders 1',
    ]);
  });

  it('cuts an automatic name to the 255 characters of a name, keeping its count', async () => {
    const { probaraSnap, test, descriptions } = harness();
    Object.assign(test, { name: 'x'.repeat(300) });

    await probaraSnap();

    const [{ name } = { name: '' }] = descriptions();
    expect(name).toHaveLength(255);
    expect(name.endsWith('x 1')).toBe(true);
  });

  it('captures the ARIA snapshot beside the screenshot, or alone', async () => {
    const { probaraSnap, probaraAriaSnapshot, attached, descriptions } = harness();

    await probaraSnap('cart', { ariaSnapshot: true });
    await probaraAriaSnapshot('tree', { tag: 'a11y' });

    expect(descriptions()).toMatchObject([
      { name: 'cart', captureIndex: 0 },
      { name: 'cart', kind: 'aria', captureIndex: 0, parentName: 'cart' },
      { name: 'tree', kind: 'aria', captureIndex: 1, tags: ['a11y'] },
    ]);
    expect(descriptions()[2]).not.toHaveProperty('parentName');
    expect(attached.at(-1)).toMatchObject({
      contentType: SNAP_TEXT_CONTENT_TYPE,
      body: '- button "Pay"',
    });
  });

  it('refuses a name used twice in a test, and takes it again in a retry or a repeat', async () => {
    const { probaraSnap, test, attached } = harness();
    await probaraSnap('cart');

    await expect(probaraSnap('cart')).rejects.toThrow(
      'probaraSnap(): the name "cart" is already used in this test: screenshot names must be unique within a test',
    );
    test.result = { retryCount: 1 };
    await probaraSnap('cart');
    test.result = { retryCount: 0, repeatCount: 1 };
    await probaraSnap('cart');

    expect(attached).toHaveLength(6);
  });

  it('asks the provider for a JPEG, and for its own format without a type', async () => {
    const { probaraSnap, formats } = harness();

    await probaraSnap('cart', { type: 'jpeg', quality: 80 });
    await probaraSnap('home');

    expect(formats).toEqual([{ type: 'jpeg', quality: 80 }, {}]);
  });

  it('refuses a blank name and a wrong option before it captures', async () => {
    const { probaraSnap, calls } = harness();

    await expect(probaraSnap(' ')).rejects.toThrow('the name must be a non-blank string');
    await expect(probaraSnap('cart', { quality: 80 })).rejects.toThrow(
      'quality is for the type jpeg alone',
    );
    expect(calls).toEqual([]);
  });

  it('captures nothing outside browser mode or outside a test, and says so once', async () => {
    const node = harness();
    node.noPage();
    await node.probaraSnap('cart');
    await node.probaraSnap('home');
    const outside = harness();
    outside.outside();
    await outside.probaraSnap('cart');

    expect(node.warnings).toEqual([NOT_IN_BROWSER]);
    expect(outside.warnings).toEqual([NOT_IN_BROWSER]);
    expect([...node.attached, ...outside.attached, ...outside.calls]).toEqual([]);
  });
});

describe('probaraTextSnapshot', () => {
  it('attaches a text as it is, and any other value through the serializer, without a page', async () => {
    const { probaraTextSnapshot, noPage, attached, descriptions } = harness();
    noPage();

    await probaraTextSnapshot('a\nb', { name: 'log' });
    await probaraTextSnapshot({ total: 3 }, { extension: 'json', description: 'The order' });
    await probaraTextSnapshot([1, 2], { name: 'sum', serialize: (value) => String(value) });

    expect(descriptions()).toEqual([
      { name: 'log', kind: 'text', captureIndex: 0, extension: 'txt' },
      {
        name: 'cart > renders 1',
        kind: 'text',
        captureIndex: 1,
        extension: 'json',
        description: 'The order',
      },
      { name: 'sum', kind: 'text', captureIndex: 2, extension: 'txt' },
    ]);
    expect(
      attached
        .filter(({ contentType }) => contentType === SNAP_TEXT_CONTENT_TYPE)
        .map(({ body }) => body),
    ).toEqual(['a\nb', '{"total":3}', '1,2']);
  });

  it('refuses an extension that is no file extension', async () => {
    const { probaraTextSnapshot, attached } = harness();

    await expect(probaraTextSnapshot('a', { extension: '../x' })).rejects.toThrow(
      'extension must be letters and digits',
    );
    expect(attached).toEqual([]);
  });
});
