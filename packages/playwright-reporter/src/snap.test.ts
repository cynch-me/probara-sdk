import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { snapCapturesOf } from '@probara/core';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakePage, png, type Attachment } from '../test/support/snap-fakes.js';
import { createSnapHelpers, type ProbaraSnapOptions } from './snap.js';

function setup() {
  let info = { attachments: [] as Attachment[] };
  const { probaraSnap } = createSnapHelpers(() => info);
  return {
    snap: (page: Page, name: string, options?: ProbaraSnapOptions) =>
      probaraSnap(page, name, options),
    attachments: () => info.attachments,
    captures: () =>
      snapCapturesOf(info.attachments, { automationKey: 'k' }).map((capture) => {
        const taken = { ...capture };
        delete taken.test;
        return taken;
      }),
    nextTest: () => {
      info = { attachments: [] };
    },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('probaraSnap', () => {
  it('holds the page still, takes a PNG and gives the page back', async () => {
    const { page, calls, of } = fakePage();

    await setup().snap(page, 'home', { hide: ['.clock'], remove: ['.ad'], fullPage: true });

    expect(calls.map((call) => call.method)).toEqual(['hold', 'fix', 'screenshot', 'restore']);
    expect(of('hold')[0]?.argument).toMatchObject({
      fullPage: true,
      viewports: false,
      hide: ['.clock'],
      remove: ['.ad'],
    });
    expect(of('screenshot')[0]?.argument).toMatchObject({
      type: 'png',
      fullPage: true,
      animations: 'disabled',
      caret: 'hide',
    });
  });

  it('captures the viewport, not the whole page, by default', async () => {
    const { page, of } = fakePage();

    await setup().snap(page, 'home');

    expect(of('screenshot')[0]?.argument).toMatchObject({ fullPage: false });
  });

  it('takes a JPEG of the quality asked for', async () => {
    const { page, of } = fakePage();

    await setup().snap(page, 'home', { type: 'jpeg', quality: 80 });
    await setup().snap(page, 'cart', { type: 'jpeg' });

    const [home, cart] = of('screenshot').map(({ argument }) => argument);
    expect(home).toMatchObject({ type: 'jpeg', quality: 80 });
    expect(cart).toMatchObject({ type: 'jpeg' });
    expect(cart).not.toHaveProperty('quality');
  });

  it('names the screenshot an ARIA snapshot was taken with, and none for one taken alone', async () => {
    const info = { attachments: [] as Attachment[] };
    const helpers = createSnapHelpers(() => info);
    const body = { ariaSnapshot: () => Promise.resolve('- heading "Shop"') };
    const page = { ...fakePage().page, locator: () => body } as unknown as Page;

    await helpers.probaraSnap(page, 'home', { ariaSnapshot: true });
    await helpers.probaraAriaSnapshot(page, 'menu');

    const captures = snapCapturesOf(info.attachments, { automationKey: 'k' });
    expect(captures.map(({ name, kind, parentName }) => [name, kind, parentName])).toEqual([
      ['home', undefined, undefined],
      ['home', 'aria', 'home'],
      ['menu', 'aria', undefined],
    ]);
  });

  it('gives the page back when Playwright cannot take the screenshot', async () => {
    const { page, calls } = fakePage();
    const broken = {
      ...page,
      screenshot: () => Promise.reject(new Error('Target closed')),
    } as unknown as Page;

    await expect(setup().snap(broken, 'home')).rejects.toThrow('Target closed');

    expect(calls.at(-1)).toEqual({ method: 'restore' });
  });

  it('masks selectors, locators and the elements the page marks', async () => {
    const { page, of } = fakePage();
    const locator = { selector: 'role=img' };

    await setup().snap(page, 'home', { mask: ['.avatar', locator as never] });

    expect(of('screenshot')[0]?.argument).toMatchObject({
      mask: [
        { selector: '[data-probara-snap="blackout"]' },
        { selector: '[data-probara-snap-mask]' },
        { selector: '.avatar' },
        locator,
      ],
    });
  });

  it('leaves the carets and the animations alone when asked, and passes the scale', async () => {
    const { page, of } = fakePage();

    await setup().snap(page, 'home', {
      animations: 'allow',
      stabilize: { hideCarets: false },
      scale: 'css',
    });

    expect(of('screenshot')[0]?.argument).toMatchObject({
      animations: 'allow',
      caret: 'initial',
      scale: 'css',
    });
  });

  it('attaches the PNG with its name, browser, viewport, color scheme and comparison for the reporter', async () => {
    const { snap, captures } = setup();

    await snap(fakePage({ dark: true }).page, 'home', { diff: 'sensitive' });
    await snap(fakePage({ viewport: null }).page, 'cart');

    expect(captures()).toEqual([
      {
        name: 'home',
        browser: 'webkit',
        viewport: { width: 1280, height: 720 },
        document: { width: 1280, height: 2000 },
        mediaType: 'screen',
        colorMode: 'dark',
        diff: 'sensitive',
        body: png(7),
      },
      {
        name: 'cart',
        browser: 'webkit',
        viewport: { width: 1, height: 1 },
        document: { width: 1280, height: 2000 },
        mediaType: 'screen',
        colorMode: 'light',
        body: png(7),
      },
    ]);
  });

  it('attaches the browser version and the page of an http or https URL, and leaves out any other page', async () => {
    const { snap, captures } = setup();
    const browser = { name: 'webkit', version: '18.2' };

    await snap(fakePage({ url: 'https://shop.test/cart?step=2', browser }).page, 'cart');
    await snap(fakePage({ browser }).page, 'blank');

    const [cart, blank] = captures();
    expect(cart).toMatchObject({ browserVersion: '18.2', url: 'https://shop.test/cart?step=2' });
    expect(blank).toMatchObject({ browserVersion: '18.2' });
    expect(blank).not.toHaveProperty('url');
  });

  it('names Electron, which has no browser, from the user agent of its window', async () => {
    const { snap, captures } = setup();
    const userAgent = 'Mozilla/5.0 Chrome/140.0.0.0 Electron/38.1.2 Safari/537.36';

    await snap(fakePage({ browser: null, userAgent, viewport: null }).page, 'window');
    await snap(fakePage({ browser: null }).page, 'persistent');

    const [window, persistent] = captures();
    expect(window).toMatchObject({ browser: 'electron', browserVersion: '38.1.2' });
    expect(persistent).not.toHaveProperty('browser');
  });

  it('reads the size of a page without a viewport, such as an Electron window, in the page', async () => {
    const { snap, captures } = setup();

    await snap(fakePage({ viewport: null, window: { width: 1100, height: 700 } }).page, 'window');

    expect(captures()[0]).toMatchObject({ viewport: { width: 1100, height: 700 } });
  });

  it('throws on a name already used in the test, and takes it again in another test', async () => {
    const { snap, nextTest, attachments } = setup();
    await snap(fakePage().page, 'home');

    await expect(snap(fakePage().page, 'home')).rejects.toThrow(
      'probaraSnap(): the name "home" is already used in this test: screenshot names must be unique within a test',
    );
    expect(attachments()).toHaveLength(2);

    nextTest();
    await expect(snap(fakePage().page, 'home')).resolves.toBeUndefined();
  });

  it('refuses a wrong name or option before it touches the page', async () => {
    const { snap, attachments } = setup();
    const { page, calls } = fakePage();

    await expect(snap(page, '  ')).rejects.toThrow('probaraSnap(): the name must be a non-blank');
    await expect(snap(page, 'x'.repeat(256))).rejects.toThrow('at most 255 characters');
    await expect(snap(page, 7 as unknown as string)).rejects.toThrow('probaraSnap(): the name');
    await expect(snap(page, 'home', { quality: 80 })).rejects.toThrow(
      'probaraSnap(): quality is for the type jpeg alone',
    );
    await expect(snap(page, 'home', { hasText: 'Pay' })).rejects.toThrow('need an element');
    await expect(
      snap(page, 'home', { element: '.a', clip: { x: 0, y: 0, width: 1, height: 1 } }),
    ).rejects.toThrow('clip needs a page');
    await expect(
      snap(fakePage({ viewport: null }).page, 'home', { viewports: ['iphone-14'] }),
    ).rejects.toThrow('viewports needs a page with a viewport');
    expect(calls).toEqual([]);
    expect(attachments()).toEqual([]);
  });

  it('takes the capture defaults of the run, under its own options', async () => {
    vi.stubEnv('PROBARA_SNAP_DEFAULTS', '{"hide":[".clock"],"fullPage":true,"scale":"css"}');
    const { page, of } = fakePage();

    await setup().snap(page, 'home', { fullPage: false });

    expect(of('hold')[0]?.argument).toMatchObject({ hide: ['.clock'], fullPage: false });
    expect(of('screenshot')[0]?.argument).toMatchObject({ scale: 'css', fullPage: false });
  });

  it('saves the screenshot and what is said of it in the folder of a script, without a test', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'probara-snap-script-'));
    onTestFinished(() => {
      rmSync(folder, { recursive: true, force: true });
    });
    const { probaraSnap } = createSnapHelpers(() => {
      throw new Error('no test');
    });

    await probaraSnap(fakePage().page, 'home', { output: join(folder, 'option') });
    vi.stubEnv('PROBARA_SNAP_OUTPUT', join(folder, 'variable'));
    await probaraSnap(fakePage().page, 'home', { tag: 'smoke' });
    await probaraSnap(fakePage().page, 'home', { tag: 'again' });

    for (const saved of ['option', 'variable']) {
      expect(readdirSync(join(folder, saved))).toEqual([
        expect.stringMatching(/^home-[0-9a-f]{12}\.png$/),
        expect.stringMatching(/^home-[0-9a-f]{12}\.png\.probara\.json$/),
      ]);
    }
    const [image = '', sidecar = ''] = readdirSync(join(folder, 'variable'));
    expect(readFileSync(join(folder, 'variable', image))).toEqual(png(7));
    expect(JSON.parse(readFileSync(join(folder, 'variable', sidecar), 'utf8'))).toMatchObject({
      name: 'home',
      browser: 'webkit',
      viewport: { width: 1280, height: 720 },
      tags: ['again'],
      sdk: { name: '@probara/playwright-reporter' },
    });
  });

  it('throws outside a test', async () => {
    const { probaraSnap } = createSnapHelpers(() => {
      throw new Error('test.info() can only be called while test is running');
    });

    await expect(probaraSnap(fakePage().page, 'home')).rejects.toThrow(
      'probaraSnap() only works while a test runs (in a test, a hook or a fixture)',
    );
  });
});
