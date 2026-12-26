/**
 * The page side of every `probaraSnap` (core's `snap-page.ts`) on real Chromium pages: what each stabilization step
 * waits for and changes, and that the page is as it was afterwards. The script is the one the Playwright reporter
 * evaluates; the Vitest and Cypress reporters call the same function in the page.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  settleSnapPage,
  snapPageScript,
  type SnapPage,
  type SnapPageContext,
} from '@probara/core/browser';
import { chromium, type Browser, type ElementHandle, type JSHandle, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const TIMEOUT = 60_000;
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
/** Two frames of 1x1: red, then blue. */
const GIF = Buffer.from(
  '47494638396101000100f00000ff00000000ff21ff0b4e45545343415045322e30030100000021f9040005000000' +
    '2c0000000001000100000202440100' +
    '21f90400050000002c00000000010001000002024c01003b',
  'hex',
);

let browser: Browser;
let server: Server;
let origin: string;
let page: Page;
/** The answers held back until the test lets them go. */
let held: (() => void)[];

function released(): void {
  for (const answer of held.splice(0)) answer();
}

beforeAll(async () => {
  held = [];
  server = createServer((request, response) => {
    const url = request.url ?? '/';
    if (url.startsWith('/strict')) {
      response.setHeader('content-security-policy', "default-src 'self'");
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><p class="clock">12:00</p><input>');
      return;
    }
    if (url === '/') {
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html>');
      return;
    }
    const answer = () => {
      if (url.startsWith('/missing')) response.statusCode = 404;
      response.setHeader('content-type', url.includes('gif') ? 'image/gif' : 'image/png');
      response.end(url.includes('gif') ? GIF : PIXEL);
    };
    if (url.startsWith('/slow')) held.push(answer);
    else answer();
  }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, TIMEOUT);

afterAll(async () => {
  server.closeAllConnections();
  await browser.close();
  server.close();
});

beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  await page.goto(origin);
});

afterEach(async () => {
  released();
  await page.close();
});

async function snapPage(): Promise<JSHandle<SnapPage>> {
  return page.evaluateHandle<SnapPage>(snapPageScript());
}

/** Holds the page as an adapter does, and answers what is pending once it was given `ms` to settle. */
async function settle(
  snap: JSHandle<SnapPage>,
  context: SnapPageContext = {},
  timeoutMs = 5000,
): Promise<void> {
  await settleSnapPage(
    {
      hold: () =>
        snap.evaluate((target, given) => {
          target.hold(given);
        }, context),
      pending: () => snap.evaluate((target) => target.pending()),
      fix: () =>
        snap.evaluate((target) => {
          target.fix();
        }),
      restore: () => restore(snap),
    },
    timeoutMs,
  );
}

function restore(snap: JSHandle<SnapPage>): Promise<void> {
  return snap.evaluate((target) => {
    target.restore();
  });
}

/** A computed style, of an element or of its document. */
function styleOf(selector: string, property: string): Promise<string> {
  return page.evaluate(
    `getComputedStyle(document.querySelector(${JSON.stringify(selector)})).getPropertyValue(${JSON.stringify(property)})`,
  );
}

function markup(): Promise<string> {
  return page.evaluate('document.documentElement.outerHTML');
}

describe('the page of a capture', () => {
  it('waits for every image, lazy ones included, and for none that fails to load', async () => {
    await page.evaluate(
      `document.body.innerHTML = '<div style="height:9000px"></div><img src="/slow-a.png" loading="lazy"><img src="/missing.png">'`,
    );
    const before = await markup();
    const snap = await snapPage();

    await expect(settle(snap, {}, 300)).rejects.toThrow('- some images are still loading');
    expect(await markup()).toBe(before);

    const settled = settle(snap);
    await expect.poll(() => held.length).toBeGreaterThan(0);
    released();
    await settled;
    expect(await page.evaluate('document.images[0].complete')).toBe(true);
    await restore(snap);
    expect(await markup()).toBe(before);
  });

  it('waits for the fonts', async () => {
    await page.evaluate(`
      const face = new FontFace('Slow', 'url(/slow-font.woff2)');
      document.fonts.add(face);
      void face.load().catch(() => undefined);
    `);
    const snap = await snapPage();

    await expect(settle(snap, {}, 200)).rejects.toThrow('- some fonts are still loading');
    await settle(snap, { stabilize: { waitForFonts: false } });
  });

  it('waits for visible elements that are busy, and lists everything that is pending', async () => {
    await page.evaluate(
      `document.body.innerHTML = '<p aria-busy="true">Loading</p><img src="/slow-b.png"><i aria-busy="true" hidden></i>'`,
    );
    const snap = await snapPage();

    await expect(settle(snap, {}, 200)).rejects.toThrow(
      'probaraSnap(): the page did not settle in 200 ms:\n- some images are still loading\n- some elements are still busy (aria-busy="true")',
    );
    await page.evaluate(`document.querySelector('p').ariaBusy = 'false'`);
    await settle(snap, { stabilize: { waitForImages: false } });
  });

  it('waits for the background images of marked elements only, or of a selector', async () => {
    await page.evaluate(`
      document.head.innerHTML = '<style>.hero::before { content: ""; background-image: url("/slow-(bg).png") }</style>';
      document.body.innerHTML = '<div class="hero">Hero</div>';
    `);
    held.length = 0;
    const snap = await snapPage();

    await settle(snap);
    await restore(snap);
    await page.evaluate(
      `document.querySelector('.hero').setAttribute('data-probara-snap-background', '')`,
    );
    await expect(settle(snap, {}, 200)).rejects.toThrow(
      '- some background images are still loading',
    );
    await settle(snap, { stabilize: { waitForBackgroundImages: false } });
    await restore(snap);
    await page.evaluate(
      `document.querySelector('.hero').removeAttribute('data-probara-snap-background')`,
    );
    await expect(
      settle(snap, { stabilize: { waitForBackgroundImages: { selector: '.hero' } } }, 200),
    ).rejects.toThrow('- some background images are still loading');
  });

  it('shows the first frame of a GIF, and gives the GIF back', async () => {
    await page.evaluate(
      `document.body.innerHTML = '<img src="/spinner.gif" style="width:10px;height:10px">'`,
    );
    const before = await markup();
    const snap = await snapPage();
    await page.waitForTimeout(150);

    await settle(snap);

    expect(await page.evaluate('document.images[0].src')).toMatch(/^data:image\/png/);
    const color = await page.evaluate(`(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      context.drawImage(document.images[0], 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data];
    })()`);
    expect(color).toEqual([255, 0, 0, 255]);
    await restore(snap);
    expect(await markup()).toBe(before);

    await settle(snap, { stabilize: { pauseGifs: false } });
    expect(await page.evaluate('document.images[0].getAttribute("src")')).toBe('/spinner.gif');
  });

  it('pauses an endless SVG animation at its start, lets one that ends be, and resumes it', async () => {
    await page.evaluate(`document.body.innerHTML = \`
      <svg id="endless"><rect width="9" height="9"><animate attributeName="x" from="0" to="90" dur="1s" repeatCount="indefinite"/></rect></svg>
      <svg id="ends"><rect width="9" height="9"><animate attributeName="x" from="0" to="90" dur="1s"/></rect></svg>\``);
    await page.waitForTimeout(100);
    const snap = await snapPage();
    const paused = () =>
      page.evaluate(
        `['endless', 'ends'].map((id) => document.getElementById(id).animationsPaused())`,
      );

    await settle(snap);

    expect(await paused()).toEqual([true, false]);
    expect(await page.evaluate('document.getElementById("endless").getCurrentTime()')).toBe(0);
    await restore(snap);
    expect(await paused()).toEqual([false, false]);
  });

  it('takes the largest candidate of a srcset with several viewports only', async () => {
    await page.evaluate(
      `document.body.innerHTML = '<img sizes="100vw" srcset="/w_1,h_1/s.png 400w, /w_2,h_2/l.png 1600w" src="/s.png">'`,
    );
    const before = await markup();
    const source = () => page.evaluate<string>('document.images[0].currentSrc');
    const snap = await snapPage();

    await settle(snap);
    expect(await source()).toBe(`${origin}/w_1,h_1/s.png`);
    await restore(snap);

    await settle(snap, { viewports: true });
    expect(await source()).toBe(`${origin}/w_2,h_2/l.png`);
    await restore(snap);
    expect(await markup()).toBe(before);
  });

  it('rounds the size of images to whole pixels, padding left alone', async () => {
    await page.evaluate(
      `document.body.innerHTML = '<img src="/a.png" style="width: 33.4px; height: 20.6px; padding: 5px;">'`,
    );
    const before = await markup();
    const size = () =>
      page.evaluate(
        '(({ width, height }) => [width, height])(document.images[0].getBoundingClientRect())',
      );
    const snap = await snapPage();

    await settle(snap);
    expect(await size()).toEqual([43, 31]);
    await restore(snap);
    expect(await markup()).toBe(before);
    await settle(snap, { stabilize: { roundImageSize: false } });
    expect(await size()).not.toEqual([43, 31]);
  });

  it('holds sticky and fixed elements in place in a full page only, when that moves nothing', async () => {
    await page.evaluate(`
      document.body.style.margin = '0';
      document.body.innerHTML = '<div id="bar" style="position: fixed; top: 0px; left: 0px; width: 50px; height: 20px;"></div>' +
        '<div id="low" style="position: fixed; bottom: 0px; height: 20px;"></div>' +
        '<div style="height:2000px"><div id="head" style="position: sticky; top: 0px;">Head</div></div>';
      document.body.style.position = 'relative';
    `);
    const before = await markup();
    const positions = async () => [
      await styleOf('#bar', 'position'),
      await styleOf('#low', 'position'),
      await styleOf('#head', 'position'),
    ];
    const snap = await snapPage();

    await settle(snap);
    expect(await positions()).toEqual(['fixed', 'fixed', 'sticky']);
    await restore(snap);
    await settle(snap, { fullPage: true });
    expect(await positions()).toEqual(['absolute', 'fixed', 'relative']);
    await restore(snap);
    expect(await markup()).toBe(before);
  });

  it('turns off the spellcheck, the caret, the scrollbars and the font smoothing of the system, each by its name', async () => {
    await page.evaluate(
      `document.body.innerHTML = '<textarea>teh</textarea><input spellcheck="true"><div style="height:2000px"></div>'`,
    );
    const before = await markup();
    const state = async () => ({
      spellcheck: await page.evaluate(
        `[...document.querySelectorAll('textarea, input')].map((field) => field.spellcheck)`,
      ),
      caret: await styleOf('textarea', 'caret-color'),
      scrollbar: await styleOf('html', 'scrollbar-width'),
      smoothing: await styleOf('textarea', '-webkit-font-smoothing'),
    });
    const untouched = await state();
    const snap = await snapPage();

    await settle(snap);
    expect(await state()).toEqual({
      spellcheck: [false, false],
      caret: 'rgba(0, 0, 0, 0)',
      scrollbar: 'none',
      smoothing: 'antialiased',
    });
    await restore(snap);
    expect(await markup()).toBe(before);
    expect(await state()).toEqual(untouched);

    await settle(snap, {
      stabilize: {
        disableSpellcheck: false,
        hideCarets: false,
        hideScrollbars: false,
        fontAntialiasing: false,
      },
    });
    expect(await state()).toEqual(untouched);
    await restore(snap);
    await settle(snap, { stabilize: false });
    expect(await state()).toEqual(untouched);
  });

  it('stops CSS animations unless they are allowed, whatever the stabilization is', async () => {
    await page.evaluate(
      `document.body.innerHTML = '<p style="animation: spin 3s; transition: color 2s">x</p>'`,
    );
    const snap = await snapPage();

    await settle(snap, { stabilize: false });
    expect(await styleOf('p', 'animation-duration')).toBe('0s');
    await restore(snap);
    await settle(snap, { animations: 'allow' });
    expect(await styleOf('p', 'animation-duration')).toBe('3s');
  });

  it('applies the attributes of the page, the css of the capture and its class, only while it captures', async () => {
    await page.evaluate(`document.body.innerHTML = \`
      <b id="clear" data-probara-snap="transparent">12:00</b>
      <b id="gone" data-probara-snap="removed">Ad</b>
      <b id="hidden" data-probara-snap-hide>x</b>
      <b id="square" data-probara-snap-no-radius style="border-radius: 8px">x</b>
      <b id="round" data-probara-snap-no-radius="false" style="border-radius: 8px">x</b>
      <b id="clock">x</b><b id="banner">x</b>\``);
    const before = await markup();
    const state = async () => [
      await styleOf('#clear', 'opacity'),
      await styleOf('#gone', 'display'),
      await styleOf('#hidden', 'visibility'),
      await styleOf('#square', 'border-top-left-radius'),
      await styleOf('#round', 'border-top-left-radius'),
      await styleOf('#clock', 'visibility'),
      await styleOf('#banner', 'display'),
      await styleOf('#clock', 'color'),
    ];
    const untouched = await state();
    const snap = await snapPage();

    await settle(snap, {
      hide: ['#clock'],
      remove: ['#banner'],
      css: '.probara-snap #clock { color: rgb(1, 2, 3) }',
    });

    expect(await state()).toEqual([
      '0',
      'none',
      'hidden',
      '0px',
      '8px',
      'hidden',
      'none',
      'rgb(1, 2, 3)',
    ]);
    await restore(snap);
    expect(await state()).toEqual(untouched);
    expect(await markup()).toBe(before);
  });

  it('refuses a selector that is no CSS, and leaves the page as it was', async () => {
    const before = await markup();
    const snap = await snapPage();

    await expect(settle(snap, { hide: ['.clock['] })).rejects.toThrow(
      'probaraSnap(): ".clock[" is no valid CSS selector',
    );
    expect(await markup()).toBe(before);
    expect(await page.evaluate('document.adoptedStyleSheets.length')).toBe(0);
  });

  it('covers elements with boxes of a color, above a modal dialog', async () => {
    await page.evaluate(`
      document.body.innerHTML = '<div style="height:900px"></div><dialog style="margin:0;padding:0;border:0;width:100px;height:100px"><p style="margin:0;height:50px" class="price">9</p></dialog>';
      document.querySelector('dialog').showModal();
    `);
    const before = await markup();
    const snap = await snapPage();
    await settle(snap);

    await snap.evaluate((target) => {
      target.cover(['.price'], 'rgb(0, 128, 0)');
    });

    const shot = await page.screenshot();
    const at = await page.evaluate(
      `(async (source) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + source;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        return [...context.getImageData(20, 20, 1, 1).data];
      })(${JSON.stringify(shot.toString('base64'))})`,
    );
    expect(at).toEqual([0, 128, 0, 255]);
    await restore(snap);
    expect(await markup()).toBe(before);
  });

  it('says how an element can be seen: as itself when it has a size and is not hidden', async () => {
    await page.setContent(`<style>i { display: block; width: 9px; height: 9px }</style>
      <i id="shown"></i><i id="clear" style="opacity: 0"></i>
      <i id="flat" style="height: 0"></i><i id="gone" style="display: none"></i>
      <div style="visibility: hidden"><i id="hidden"></i><i id="back" style="visibility: visible"></i></div>`);
    const snap = await snapPage();

    const looks = await snap.evaluate(
      (held, elements) => elements.map((each) => held.look(each) ?? null),
      await page.$$('i'),
    );

    expect(looks).toEqual(['itself', 'itself', null, null, null, 'itself']);
  });

  /** How the element `#it` is seen, and the part of the page a capture of it takes. */
  async function seenOf(markup: string, canvas?: { padding: number; ignore: string }) {
    await page.setContent(
      `<style>body { margin: 0 } #it { margin: 20px 0 0 30px }</style>${markup}`,
    );
    const snap = await snapPage();
    const element = await page.$('#it');
    const look = await snap.evaluate(
      (held, asked) => held.look(asked.element, asked.canvas) ?? null,
      { element, canvas },
    );
    if (look === null) return { look };
    const box = await snap.evaluateHandle(
      (held, asked) => held.frame({ ...asked, padding: [0, 0, 0, 0] }) as object,
      { element, canvas },
    );
    const { x, y, width, height } =
      (await (box.asElement() as ElementHandle | null)?.boundingBox()) ?? {};
    await restore(snap);
    return { look, box: [x, y, width, height] };
  }

  const blue = 'background: blue; width: 50px; height: 40px;';

  it.each([
    [
      'without a height, whose content overflows',
      `<div id="it" style="height: 0"><div style="${blue}"></div></div>`,
      [30, 20, 50, 40],
    ],
    [
      'with display: contents',
      `<div style="padding: 5px"><div id="it" style="display: contents"><p style="margin: 0; ${blue}"></p></div></div>`,
      [5, 5, 50, 40],
    ],
    [
      'that is a horizontal line of an SVG',
      '<svg width="100" height="50" style="display: block"><line id="it" x1="10" y1="20" x2="60" y2="20" stroke="red" stroke-width="4"/></svg>',
      [8, 18, 54, 4],
    ],
    [
      'whose children are all absolute',
      `<div id="it" style="position: relative; width: 0"><i style="position: absolute; ${blue}"></i><i style="position: absolute; left: 60px; top: 10px; ${blue}"></i></div>`,
      [30, 20, 110, 50],
    ],
    [
      'that is hidden and has a visible child',
      `<div id="it" style="visibility: hidden; width: 200px"><div style="visibility: visible; ${blue}"></div></div>`,
      [30, 20, 50, 40],
    ],
    [
      'without a height, whose content is black',
      `<div id="it" style="height: 0"><div style="background: black; width: 50px; height: 40px"></div></div>`,
      [30, 20, 50, 40],
    ],
    [
      'without a height, whose content only has a border',
      `<div id="it" style="height: 0"><div style="border: 5px solid; width: 40px; height: 30px"></div></div>`,
      [30, 20, 50, 40],
    ],
    [
      'whose content is cut by a box that hides its overflow',
      `<div id="it" style="height: 0"><div style="overflow: hidden; width: 20px; height: 10px"><div style="${blue}"></div></div></div>`,
      [30, 20, 20, 10],
    ],
  ])('frames what is seen of an element %s', async (_case, markup, box) => {
    expect(await seenOf(markup)).toEqual({ look: 'content', box });
  });

  it.each([
    ['nothing', '<div id="it" style="height: 0"></div>'],
    ['blank text', '<div id="it" style="display: contents"> </div>'],
    ['a transparent box', '<div id="it" style="height: 0"><div style="height: 40px"></div></div>'],
    [
      'a box of transparent paint alone',
      `<div id="it" style="height: 0"><div style="height: 40px; background: linear-gradient(transparent, rgb(0 0 0 / 0)); border: 2px solid transparent; outline: 2px solid transparent; box-shadow: 0 0 9px transparent, 0 0 0 0 red"><p style="color: transparent">Text</p></div></div>`,
    ],
    [
      'a shape without paint',
      '<svg width="0" height="0" style="display: block"><path id="it" d="M0 0h24v24H0z" fill="none"/></svg>',
    ],
    [
      'a box out of the page',
      `<div id="it" style="width: 0"><i style="position: absolute; left: -900px; ${blue}"></i></div>`,
    ],
  ])('sees nothing of an element without a size that holds %s', async (_case, markup) => {
    expect(await seenOf(markup)).toEqual({ look: null });
  });

  it.each([
    ['rgb(0, 0, 0)', true],
    ['rgb(255, 0, 0)', true],
    ['orange', true],
    ['rgba(0, 0, 0, 0.5)', true],
    ['rgba(10, 20, 30, 0)', false],
    ['transparent', false],
    ['rgb(255 0 0 / 0%)', false],
    ['color(srgb 0 0 0)', true],
    ['color(srgb 1 0 0 / 0)', false],
    ['color(srgb 1 0 0 / none)', false],
    ['oklch(0.6 0.2 0)', true],
    ['oklch(0.6 0.2 0 / 0)', false],
    ['lab(50 40 0)', true],
  ])('tells whether %s is seen by its alpha alone', async (color, seen) => {
    const holding = (style: string) =>
      seenOf(`<div id="it" style="height: 0"><div style="${style}"></div></div>`);
    const size = 'width: 50px; height: 40px';
    const expected = seen ? { look: 'content', box: [30, 20, 50, 40] } : { look: null };
    expect(await holding(`${size}; background: ${color}`)).toEqual(expected);
    expect(await holding(`${size}; box-sizing: border-box; border: 3px solid ${color}`)).toEqual(
      expected,
    );
  });

  it.each([
    [
      'cut by a box that hides its overflow',
      `<div style="overflow: hidden; width: 50px; height: 20px"><div id="it" style="margin: 0; background: red; width: 200px; height: 100px"></div></div>`,
      [0, 0, 50, 20],
    ],
    [
      'inside the border of the box that cuts it',
      `<div style="overflow: hidden; border: 5px solid; width: 50px; height: 20px"><div id="it" style="margin: 0; background: red; width: 200px; height: 100px"></div></div>`,
      [5, 5, 50, 20],
    ],
    [
      'cut in one direction only',
      `<div style="overflow-x: clip; width: 50px; height: 20px"><div id="it" style="margin: 0; background: red; width: 200px; height: 100px"></div></div>`,
      [0, 0, 50, 100],
    ],
    [
      'cut by a clip-path',
      `<div style="clip-path: inset(10px 20px 30px 40px); width: 200px; height: 100px"><div id="it" style="margin: 0; background: red; width: 200px; height: 100px"></div></div>`,
      [40, 10, 140, 60],
    ],
    [
      'cut by a clip-path of its own',
      `<div id="it" style="margin: 0; background: red; width: 200px; height: 100px; clip-path: polygon(0 0, 50% 0, 50% 50px)"></div>`,
      [0, 0, 100, 50],
    ],
    [
      'cut by a box that contains its paint',
      `<div style="contain: paint; width: 50px; height: 20px"><div id="it" style="margin: 0; background: red; width: 200px; height: 100px"></div></div>`,
      [0, 0, 50, 20],
    ],
    [
      'that is absolute, cut by the box it is placed in',
      `<div style="position: relative; overflow: hidden; width: 50px; height: 20px"><p><i id="it" style="margin: 0; position: absolute; left: 0; top: 0; background: red; width: 200px; height: 100px"></i></p></div>`,
      [0, 0, 50, 20],
    ],
  ])('takes what is seen of an element %s', async (_case, markup, box) => {
    expect(await seenOf(markup)).toEqual({ look: 'content', box });
  });

  it.each([
    [
      'absolute, in a box that is not the one it is placed in',
      'position: absolute; left: 0; top: 0',
      'overflow: hidden',
    ],
    [
      'fixed, in a positioned box',
      'position: fixed; left: 0; top: 0',
      'position: relative; overflow: hidden',
    ],
  ])('takes the whole of an element that is %s', async (_case, own, container) => {
    const markup = `<div style="${container}; width: 50px; height: 20px"><i id="it" style="margin: 0; display: block; background: red; width: 200px; height: 100px; ${own}"></i></div>`;
    expect(await seenOf(markup)).toEqual({ look: 'itself', box: [0, 0, 200, 100] });
  });

  it('scrolls to an element its containers scrolled out of sight, and scrolls them back', async () => {
    const scroller = (inside: string) =>
      `<div id="scroller" style="overflow: auto; width: 100px; height: 60px"><div style="height: 500px"></div>${inside}<div style="height: 500px"></div></div>`;
    for (const [inside, look] of [
      [`<div id="it" style="margin: 0; ${blue}"></div>`, 'itself'],
      [`<div id="it" style="margin: 0; height: 0"><div style="${blue}"></div></div>`, 'content'],
    ] as const) {
      await page.setContent(`<style>body { margin: 0 }</style>${scroller(inside)}`);
      const snap = await snapPage();
      const element = await page.$('#it');
      expect(await snap.evaluate((held, it) => held.look(it), element)).toBe(look);
      const box = await snap.evaluateHandle(
        (held, it) => held.frame({ element: it, padding: [0] }) as object,
        element,
      );
      expect(await (box.asElement() as ElementHandle | null)?.boundingBox()).toEqual({
        ...{ x: 0, y: 20, width: 50, height: 40 },
      });
      expect(await page.evaluate("document.querySelector('#scroller').scrollTop")).toBe(480);
      await restore(snap);
      expect(await page.evaluate("document.querySelector('#scroller').scrollTop")).toBe(0);
    }
  });

  const canvas = { padding: 10, ignore: '.chrome' };

  it.each([
    [
      'its content, as itself',
      `<div id="it" style="padding: 10px; width: fit-content"><p style="margin: 0; ${blue}"></p></div><div class="chrome" style="${blue}"></div>`,
      { look: 'itself', box: [30, 20, 70, 60] },
    ],
    [
      'a portal alone',
      `<div id="it" style="padding: 10px; width: 0"></div><div style="position: absolute; left: 100px; top: 90px; ${blue}"></div>`,
      { look: 'content', box: [90, 80, 70, 60] },
    ],
    [
      'an absolute element alone',
      `<div id="it" style="padding: 10px; width: 0"><i style="position: absolute; left: 100px; top: 90px; ${blue}"></i></div>`,
      { look: 'content', box: [90, 80, 70, 60] },
    ],
    [
      'its content and a portal',
      `<div id="it" style="padding: 10px; width: fit-content">Text</div><div style="position: absolute; left: 100px; top: 90px; ${blue}"></div>`,
      { look: 'content', box: [30, 20, 130, 120] },
    ],
    [
      'nothing',
      '<div id="it" style="padding: 10px; width: 0"><div style="height: 9px"></div></div><div class="chrome">chrome</div>',
      { look: null },
    ],
  ])('sees of the canvas of a story %s', async (_case, markup, seen) => {
    expect(await seenOf(markup, canvas)).toEqual(seen);
  });

  it('says the size, the language, the color scheme and the media of the page', async () => {
    const snap = await snapPage();
    const facts = () => snap.evaluate((target) => target.facts());
    await page.evaluate(
      `document.body.innerHTML = '<div style="height:900px;width:700px"></div>'; document.body.style.margin = 0`,
    );

    expect(await facts()).toMatchObject({
      viewport: { width: 400, height: 300 },
      document: { width: 700, height: 900 },
      colorMode: 'light',
      mediaType: 'screen',
      url: `${origin}/`,
    });
    expect(await facts()).not.toHaveProperty('locale');

    await page.evaluate(
      `document.documentElement.lang = 'es-co'; document.body.style.colorScheme = 'dark'`,
    );
    await page.emulateMedia({ media: 'print' });
    expect(await facts()).toMatchObject({ locale: 'es-CO', colorMode: 'dark', mediaType: 'print' });
    await page.evaluate(`document.documentElement.lang = '??'`);
    expect(await facts()).not.toHaveProperty('locale');
  });

  it('works on a page whose Content-Security-Policy refuses inline scripts and styles', async () => {
    await page.goto(`${origin}/strict`);
    const snap = await snapPage();

    await settle(snap, { hide: ['.clock'], css: 'input { width: 77px }' });

    expect(await styleOf('.clock', 'visibility')).toBe('hidden');
    expect(await styleOf('input', 'width')).toBe('77px');
  });
});
