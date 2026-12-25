// The options of probaraSnap on real Chromium pages: what is captured, what the capture says of itself, and that the
// page is as it was afterwards. Each capture is read back from the attachments the reporter reads.
import { expect, test } from '@playwright/test';
import { probaraAriaSnapshot, probaraSnap } from '@probara/playwright-reporter';

const HTML = `<!doctype html><html lang="es-co"><style>
  body { margin: 0; height: 1500px }
  .box { position: absolute; left: 50px; top: 900px; width: 100px; height: 40px; background: rgb(0, 0, 255) }
  .top { height: 30px; background: rgb(0, 128, 0) }
  .top:hover { background: rgb(255, 0, 0) }
</style><body><div class="top">Menu</div><button>Pay</button><button>Cancel</button><div class="box">Blue</div></body></html>`;

function captures(info) {
  const found = [];
  for (const [index, { contentType, body }] of info.attachments.entries()) {
    if (contentType !== 'application/vnd.probara.snap+json') continue;
    const content = info.attachments[index + 1].body;
    const facts = JSON.parse(body.toString());
    found.push(
      facts.kind === 'aria'
        ? { ...facts, text: content.toString() }
        : { ...facts, size: [content.readUInt32BE(16), content.readUInt32BE(20)], png: content },
    );
  }
  return found;
}

/** The color of one pixel of a PNG. */
async function pixel(page, png, x, y) {
  return page.evaluate(
    async ([source, left, top]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return [...context.getImageData(left, top, 1, 1).data].slice(0, 3);
    },
    [png.toString('base64'), x, y],
  );
}

test.beforeEach(async ({ page }) => {
  await page.setContent(HTML);
});

test('says what the page and the options say', async ({ page }, info) => {
  await probaraSnap(page, 'facts', {
    tag: 'smoke',
    description: 'The shop',
    baseName: ['old'],
    diff: 'relaxed',
  });
  await probaraSnap(page, 'locale', { locale: 'en' });

  const [facts, locale] = captures(info);
  expect(facts).toMatchObject({
    viewport: { width: 800, height: 600 },
    document: { width: 800, height: 1500 },
    locale: 'es-CO',
    mediaType: 'screen',
    colorMode: 'light',
    browser: 'chromium',
    tags: ['smoke'],
    description: 'The shop',
    baseName: ['old'],
    diff: 'relaxed',
    captureIndex: 0,
  });
  expect(locale).toMatchObject({ locale: 'en', captureIndex: 1 });
});

test('captures each viewport under one name, and gives the page its size back', async ({
  page,
}, info) => {
  await probaraSnap(page, 'sizes', {
    viewports: [
      { width: 500, height: 400 },
      { preset: 'iphone-14', orientation: 'landscape' },
    ],
  });

  expect(
    captures(info).map(({ name, viewport, size, captureIndex }) => [
      name,
      viewport,
      size,
      captureIndex,
    ]),
  ).toEqual([
    ['sizes', { width: 500, height: 400 }, [500, 400], 0],
    ['sizes', { width: 844, height: 390 }, [844, 390], 0],
  ]);
  expect(page.viewportSize()).toEqual({ width: 800, height: 600 });
});

test('captures an element, by selector, locator or handle, with its filters and its padding', async ({
  page,
}, info) => {
  await probaraSnap(page, 'selector', { element: '.box' });
  await probaraSnap(page.locator('.box'), 'locator', { padding: [10, 20] });
  await probaraSnap(page, 'handle', { element: await page.$('.box'), padding: 5 });
  await probaraSnap(page, 'filtered', { element: 'button', hasText: 'Cancel' });
  const cancel = await page.getByRole('button', { name: 'Cancel' }).boundingBox();

  const [selector, locator, handle, filtered] = captures(info);
  expect(selector.size).toEqual([100, 40]);
  expect(locator.size).toEqual([140, 60]);
  expect(await pixel(page, locator.png, 20, 10)).toEqual([0, 0, 255]);
  expect(await pixel(page, locator.png, 19, 9)).toEqual([255, 255, 255]);
  expect(handle.size).toEqual([110, 50]);
  expect(Math.abs(filtered.size[0] - cancel.width)).toBeLessThan(2);
  await expect(probaraSnap(page.locator('.box'), 'both', { element: '.top' })).rejects.toThrow(
    'element',
  );
  await expect(probaraSnap(page, 'pad', { padding: 5 })).rejects.toThrow(
    'padding needs an element',
  );
});

test('refuses an element nobody sees, by its selector, and waits for one that shows', async ({
  page,
}, info) => {
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<b style="display: block; width: 0; height: 0"></b><i style="visibility: hidden">Gone</i>',
    );
  });
  const timeout = 300;
  const refused = (name, options) =>
    expect(probaraSnap(page, name, { timeout, ...options })).rejects;

  await refused('empty', { element: 'b', padding: 4 }).toThrow('element "b" is hidden');
  await refused('gone', { element: 'i', padding: 4 }).toThrow('element "i" is hidden');
  await refused('locator', { element: page.locator('i') }).toThrow("locator('i')");
  await refused('handle', { element: await page.$('i') }).toThrow('is hidden');
  await refused('missing', { element: 'u', padding: 4 }).toThrow('no element matches "u"');
  await refused('no-locator', { element: page.locator('u') }).toThrow('no element matches');
  expect(captures(info)).toEqual([]);

  await page.evaluate(() => {
    setTimeout(() => {
      document.querySelector('i').style.visibility = 'visible';
    }, 100);
  });
  await probaraSnap(page, 'late', { element: 'i', padding: 4 });
  expect(captures(info)).toHaveLength(1);
});

test('captures what is seen of an element without a box of its own, never blank', async ({
  page,
}, info) => {
  await page.setContent(`<style>body { margin: 0; height: 2000px }</style>
    <div id="flat" style="height: 0"><p style="margin: 0; width: 60px; height: 30px; background: rgb(0, 0, 255)"></p></div>
    <div id="contents" style="display: contents"><p style="margin: 40px 0 0; width: 70px; height: 30px; background: rgb(0, 0, 255)"></p></div>
    <svg width="100" height="20" style="display: block"><line x1="10" y1="10" x2="90" y2="10" stroke="rgb(0, 0, 255)" stroke-width="4"/></svg>
    <div id="absolute" style="position: relative; width: 0"><i style="position: absolute; top: 900px; left: 20px; width: 50px; height: 40px; background: rgb(0, 0, 255)"></i></div>`);
  await probaraSnap(page, 'flat', { element: '#flat' });
  await probaraSnap(page.locator('#contents'), 'contents');
  await probaraSnap(page, 'line', { element: 'line' });
  await probaraSnap(page, 'absolute', { element: await page.$('#absolute'), padding: 5 });

  const taken = captures(info);
  expect(taken.map(({ size }) => size)).toEqual([
    [60, 30],
    [70, 30],
    [84, 4],
    [60, 50],
  ]);
  for (const { png, size } of taken) {
    expect(await pixel(page, png, size[0] / 2, size[1] / 2)).toEqual([0, 0, 255]);
  }
  expect(await page.locator('[data-probara-snap-layer]').count()).toBe(0);
});

test('captures what its containers let see of an element, scrolled into view', async ({
  page,
}, info) => {
  const blue = 'margin: 0; width: 200px; background: rgb(0, 0, 255)';
  await page.setContent(`<style>body { margin: 0 }</style>
    <div id="list" style="width: 200px; height: 50px; overflow: hidden">
      <div style="height: 300px"></div><p id="row" style="${blue}; height: 20px"></p><div style="height: 300px"></div>
    </div>
    <div style="width: 50px; height: 20px; overflow: hidden"><p id="cut" style="${blue}; height: 100px"></p></div>`);
  await probaraSnap(page, 'row', { element: '#row' });
  await probaraSnap(page.locator('#cut'), 'cut');

  const taken = captures(info);
  expect(taken.map(({ size }) => size)).toEqual([
    [200, 20],
    [50, 20],
  ]);
  for (const { png } of taken) expect(await pixel(page, png, 10, 10)).toEqual([0, 0, 255]);
  expect(await page.locator('#list').evaluate((list) => list.scrollTop)).toBe(0);
});

test('captures a part of the page, the whole page, and a frame', async ({ page }, info) => {
  await probaraSnap(page, 'clip', { clip: { x: 0, y: 0, width: 60, height: 20 } });
  await probaraSnap(page, 'whole', { fullPage: true });
  await page.evaluate(() => {
    document.body.innerHTML =
      '<iframe width="300" height="200" style="border:0" srcdoc="<body style=\'margin:0;height:90px;background:rgb(1,2,3)\'><style>p{margin:0}</style><p>In</p></body>"></iframe>';
  });
  const frame = page.frames()[1];
  await frame.waitForSelector('p');
  await probaraSnap(frame, 'frame');
  await probaraSnap(page.frameLocator('iframe').locator('p'), 'in-frame', {
    css: 'p { color: transparent }',
  });

  const [clip, whole, body, inside] = captures(info);
  expect(clip.size).toEqual([60, 20]);
  expect(whole.size).toEqual([800, 1500]);
  expect(body.size).toEqual([300, 90]);
  expect(inside.size[0]).toBe(300);
  expect(await pixel(page, inside.png, 5, 5)).toEqual([1, 2, 3]);
});

test('masks in a color, and hides and removes what locators name', async ({ page }, info) => {
  const before = await page.content();
  await probaraSnap(page, 'masked', {
    mask: ['.top'],
    maskColor: 'rgb(9, 9, 9)',
    remove: [page.getByRole('button', { name: 'Pay' })],
    hide: [page.locator('.box')],
    fullPage: true,
  });

  const [masked] = captures(info);
  expect(await pixel(page, masked.png, 100, 10)).toEqual([9, 9, 9]);
  expect(await pixel(page, masked.png, 60, 910)).toEqual([255, 255, 255]);
  expect(await page.content()).toBe(before);
});

test('moves the mouse away, unless the hover is wanted', async ({ page }, info) => {
  await page.hover('.top');
  await probaraSnap(page, 'hovered', { disableHover: false });
  await probaraSnap(page, 'away');

  const [hovered, away] = captures(info);
  expect(await pixel(page, hovered.png, 400, 10)).toEqual([255, 0, 0]);
  expect(await pixel(page, away.png, 400, 10)).toEqual([0, 128, 0]);
});

test('calls the hooks around each capture', async ({ page }, info) => {
  const seen = [];
  await probaraSnap(page, 'hooks', {
    viewports: [
      { width: 500, height: 400 },
      { width: 600, height: 400 },
    ],
    before: async ({ stabilize }) => {
      await stabilize();
      seen.push(`before ${page.viewportSize().width}`);
    },
    after: () => {
      seen.push(`after ${page.viewportSize().width}`);
    },
  });

  expect(seen).toEqual(['before 500', 'after 500', 'before 600', 'after 600']);
  expect(captures(info)).toHaveLength(2);
});

test('fails with what is pending, and leaves the page and its size as they were', async ({
  page,
}, info) => {
  await page.evaluate(() => {
    document.querySelector('.top').ariaBusy = 'true';
  });
  const before = await page.content();
  await expect(
    probaraSnap(page, 'busy', { timeout: 200, viewports: ['iphone-14'] }),
  ).rejects.toThrow('- some elements are still busy (aria-busy="true")');

  expect(await page.content()).toBe(before);
  expect(page.viewportSize()).toEqual({ width: 800, height: 600 });
  expect(captures(info)).toEqual([]);
  await probaraSnap(page, 'busy-on-purpose', { stabilize: { waitForAriaBusy: false } });
});

test('captures the ARIA tree beside a screenshot, or alone', async ({ page }, info) => {
  await probaraSnap(page, 'both', { ariaSnapshot: true });
  await probaraAriaSnapshot(page, 'tree', { element: 'button', hasText: 'Pay' });
  await probaraAriaSnapshot(page.locator('.box'), 'box', { tag: 'a11y' });

  const [shot, beside, tree, box] = captures(info);
  expect(shot).toMatchObject({ name: 'both', captureIndex: 0 });
  expect(beside).toMatchObject({ name: 'both', kind: 'aria', captureIndex: 0 });
  expect(beside.text).toContain('- button "Pay"');
  expect(beside.text).toContain('- button "Cancel"');
  expect(tree).toMatchObject({ name: 'tree', kind: 'aria', text: '- button "Pay"' });
  expect(box).toMatchObject({ kind: 'aria', tags: ['a11y'] });
  await expect(probaraAriaSnapshot(page, 'tree')).rejects.toThrow('already used in this test');
});

test('works on a page with a strict Content-Security-Policy', async ({ page }, info) => {
  await page.route('https://shop.test/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: { 'content-security-policy': "default-src 'none'" },
      body: '<!doctype html><p>Strict</p>',
    }),
  );
  await page.goto('https://shop.test/');
  await probaraSnap(page, 'strict', { hide: ['p'], css: 'p { margin: 0 }', ariaSnapshot: true });

  expect(captures(info)[0]).toMatchObject({ url: 'https://shop.test/' });
});
