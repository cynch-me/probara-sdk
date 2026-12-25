/**
 * `cy.probaraSnap` in the browser, with a fake `cy`/`Cypress`: what it asks Cypress to capture, how it holds the
 * page still, and the two files of the attempt it hands the plugin. The real thing is proven by
 * `test/cypress-snap.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { installSupport } from './support-api.js';
import {
  ABSOLUTE,
  FRAME,
  fakeBrowser,
  HIDDEN,
  settingsOf,
  type FakeBrowser,
  type FakeBrowserFacts,
} from '../test/support/browser-fakes.js';

const SPEC = 'cypress/e2e/cart.cy.js';
const TEST = 'Cart adds an item';

/** A browser of a `cypress run` with the plugin, and one test running. */
function browser(
  settings: unknown = settingsOf({ snap: true }),
  facts?: FakeBrowserFacts,
): FakeBrowser {
  const fake = fakeBrowser({ settings, ...(facts === undefined ? {} : { facts }) });
  installSupport(fake.context);
  fake.beforeEach();
  return fake;
}

async function snap(
  fake: FakeBrowser,
  name: unknown,
  options?: unknown,
  subject?: unknown,
): Promise<void> {
  fake.command('probaraSnap')(subject, name, options);
  await fake.run();
}

/** What the description of each capture says, in order. */
function described(fake: FakeBrowser): Record<string, unknown>[] {
  return fake
    .payloads()
    .filter(({ text }) => text !== undefined)
    .map(({ text }) => JSON.parse(text ?? '') as Record<string, unknown>);
}

/** An element as a Cypress command yields it: a jQuery collection. */
const BUTTON = { 0: { nodeType: 1 }, length: 1 };

describe('cy.probaraSnap', () => {
  it('captures the viewport and hands the plugin a description and the PNG, as two files of the test', async () => {
    const fake = browser();

    await snap(fake, 'cart');

    expect(fake.screenshots).toHaveLength(1);
    const [capture] = fake.screenshots;
    expect(capture?.name).toMatch(/^probara-snap\/.+/);
    expect(capture?.options).toMatchObject({
      capture: 'viewport',
      overwrite: true,
      log: false,
      disableTimersAndAnimations: true,
    });
    expect(fake.payloads()).toEqual([
      {
        kind: 'attachment',
        line: {
          file: SPEC,
          test: TEST,
          type: 'attachment',
          name: '_probara_snap',
          contentType: 'application/vnd.probara.snap+json',
          body: 'text',
        },
        text: JSON.stringify({
          name: 'cart',
          captureIndex: 0,
          viewport: { width: 800, height: 600 },
          colorMode: 'light',
          mediaType: 'screen',
          document: { width: 800, height: 1600 },
        }),
      },
      {
        kind: 'attachment',
        line: {
          file: SPEC,
          test: TEST,
          type: 'attachment',
          name: '_probara_snap',
          contentType: 'application/vnd.probara.snap+png',
          body: 'bytes',
        },
        path: `/work/app/cypress/screenshots/${capture?.name ?? ''}.png`,
      },
    ]);
    expect(fake.sent.every((task) => task.name === 'probara' && task.log === false)).toBe(true);
  });

  it('describes the page it took, the browser version, Cypress and the retries of the test', async () => {
    const fake = browser(settingsOf({ snap: true }), {
      href: 'http://localhost:8080/cart',
      version: '14.2.0',
      browser: { name: 'chrome', version: '131.0.6778.85' },
      retries: { runMode: 2, openMode: 0 },
    });

    await snap(fake, 'cart');

    expect(described(fake)[0]).toMatchObject({
      name: 'cart',
      viewport: { width: 800, height: 600 },
      colorMode: 'light',
      url: 'http://localhost:8080/cart',
      browserVersion: '131.0.6778.85',
      automationLibrary: { name: 'cypress', version: '14.2.0' },
      retries: 2,
    });
  });

  it('leaves out a page that is no http or https URL, and reads retries given as a number', async () => {
    const fake = browser(settingsOf({ snap: true }), { href: 'about:blank', retries: 1 });

    await snap(fake, 'cart');

    expect(described(fake)[0]).toMatchObject({ retries: 1 });
    expect(described(fake)[0]).not.toHaveProperty('url');
  });

  it('takes the whole page, masks, hides and removes what the options name, and sends the comparison', async () => {
    const fake = browser();

    await snap(fake, 'cart-whole', {
      fullPage: true,
      diff: 'sensitive',
      mask: ['.total'],
      hide: ['.clock'],
      remove: ['.banner'],
    });

    expect(fake.screenshots[0]?.options).toMatchObject({ capture: 'fullPage' });
    expect(fake.asked[0]).toMatchObject([
      'hold',
      { fullPage: true, hide: ['.clock'], remove: ['.banner'] },
    ]);
    expect(fake.asked).toContainEqual([
      'cover',
      ['[data-probara-snap="blackout"]', '[data-probara-snap-mask]', '.total'],
      '#FF00FF',
    ]);
    expect(described(fake)[0]).toMatchObject({ diff: 'sensitive' });
  });

  it('takes the capture defaults of the run, under its own options', async () => {
    const snapDefaults = { hide: ['.clock'], mask: ['.total'], fullPage: true };
    const fake = browser(settingsOf({ snap: true, snapDefaults }));

    await snap(fake, 'cart', { mask: ['.price'] });

    expect(fake.screenshots[0]?.options).toMatchObject({ capture: 'fullPage' });
    expect(fake.asked[0]).toMatchObject(['hold', { fullPage: true, hide: ['.clock'] }]);
    expect(fake.asked).toContainEqual([
      'cover',
      ['[data-probara-snap="blackout"]', '[data-probara-snap-mask]', '.price'],
      '#FF00FF',
    ]);
  });

  it('holds the page still and masks it while Cypress takes the picture, and gives the page back', async () => {
    const fake = browser();

    await snap(fake, 'cart', { maskColor: 'black' });

    expect(fake.asked.map(([what]) => what)).toEqual([
      'hold',
      'fix',
      'cover',
      'screenshot',
      'restore',
    ]);
    expect(fake.asked[2]?.[2]).toBe('black');
  });

  it('fails the test with what the page still waits for, and gives the page back', async () => {
    const fake = browser();
    fake.waitFor(['some images are still loading']);

    await expect(snap(fake, 'cart', { timeout: 60 })).rejects.toThrow(
      'some images are still loading',
    );
    expect(fake.asked.at(-1)).toEqual(['restore']);
    expect(fake.screenshots).toEqual([]);
  });

  it('captures the element a command yields, with its padding, and the page after any other command', async () => {
    const fake = browser();

    await snap(fake, 'button', { padding: [5, 10] }, BUTTON);
    await snap(fake, 'visited', {}, { document: {} });
    await snap(fake, 'part', { clip: { x: 1, y: 2, width: 30, height: 40 } });

    expect(fake.screenshots.map(({ subject }) => subject)).toEqual([FRAME, undefined, undefined]);
    expect(fake.asked).toContainEqual(['frame', { element: BUTTON[0], padding: [5, 10, 5, 10] }]);
    expect(fake.screenshots[2]?.options).toMatchObject({
      clip: { x: 1, y: 2, width: 30, height: 40 },
    });
    await expect(snap(fake, 'wrong', { padding: 5 })).rejects.toThrow('padding needs an element');
    await expect(
      snap(fake, 'wrong', { clip: { x: 0, y: 0, width: 1, height: 1 } }, BUTTON),
    ).rejects.toThrow('clip needs a page, not an element');
  });

  it('fails the test without the plugin when the options of the reporter say a missing screenshot fails the run', async () => {
    const required = { snapFailOnUploadFailure: true };
    const runs = [
      [required, true],
      [{ probaraCypressReporterReporterOptions: required }, true],
      [{ ...required, snap: false }, false],
      [{}, false],
    ] as const;
    for (const [reporterOptions, fails] of runs) {
      const fake = browser(null, { config: { reporterOptions } });
      const taken = snap(fake, 'cart');
      if (fails) await expect(taken).rejects.toThrow('registers no plugin');
      else await expect(taken).resolves.toBeUndefined();
      expect(fake.screenshots).toEqual([]);
    }
    const open = { reporterOptions: required, isInteractive: true };
    await expect(snap(browser(null, { config: open }), 'cart')).resolves.toBeUndefined();
  });

  it('fails no test without the plugin when a variable turns the reports or Snap off', async () => {
    const config = { reporterOptions: { snapFailOnUploadFailure: true } };
    for (const [stdout, fails] of [
      ['false,', false],
      [' OFF ,\n', false],
      [',0', false],
      ['true,', true],
      [',', true],
      [undefined, true],
    ] as const) {
      const taken = snap(browser(null, { config, exec: { stdout } }), 'cart');
      if (fails) await expect(taken).rejects.toThrow('registers no plugin');
      else await expect(taken).resolves.toBeUndefined();
    }
  });

  it('frames an element seen by its content alone', async () => {
    const fake = browser();

    await snap(fake, 'menu', {}, ABSOLUTE);

    expect(fake.screenshots.map(({ subject }) => subject)).toEqual([FRAME]);
  });

  it('refuses an element that is hidden, by its selector', async () => {
    const fake = browser();

    await expect(snap(fake, 'hidden', { padding: 4, timeout: 1 }, HIDDEN)).rejects.toThrow(
      'the element ".hidden" is hidden or has no size',
    );

    expect(fake.screenshots).toEqual([]);
    expect(described(fake)).toEqual([]);
  });

  it('takes one screenshot per viewport under one name, then gives the page the size it had', async () => {
    const fake = browser();

    await snap(fake, 'cart', { viewports: [{ width: 1280, height: 720 }, 'iphone-16'] });
    await snap(fake, 'next');

    expect(fake.asked.filter(([what]) => what === 'viewport')).toEqual([
      ['viewport', 1280, 720],
      ['viewport', 393, 852],
      ['viewport', 800, 600],
    ]);
    expect(
      described(fake).map(({ name, viewport, captureIndex }) => [name, viewport, captureIndex]),
    ).toEqual([
      ['cart', { width: 1280, height: 720 }, 0],
      ['cart', { width: 393, height: 852 }, 0],
      ['next', { width: 800, height: 600 }, 1],
    ]);
  });

  it('scrolls a page taller than the browser window, and warns of a wider one, which Cypress cuts', async () => {
    const fake = browser();

    await snap(fake, 'phone', { viewports: ['iphone-16'] });
    await snap(fake, 'wide', { viewports: [{ width: 1600, height: 600 }] });

    expect(fake.screenshots.map(({ options }) => [options.capture, options.clip])).toEqual([
      ['fullPage', { x: 0, y: 0, width: 393, height: 852 }],
      ['viewport', undefined],
    ]);
    expect(fake.lines().filter(({ type }) => type === 'warning')).toMatchObject([
      {
        message:
          'cy.probaraSnap("wide"): the browser window is 1280 pixels wide and the page 1600, so Cypress cuts the screenshot: open a larger window (before:browser:launch)',
      },
    ]);
  });

  it('calls the screenshot hooks of the call, or those Cypress.Screenshot.defaults() set', async () => {
    const calls: unknown[] = [];
    const fake = browser(settingsOf({ snap: true }), {
      screenshot: {
        onBeforeScreenshot: () => calls.push('default before'),
        onAfterScreenshot: () => calls.push('default after'),
      },
    });

    await snap(fake, 'defaults');
    await snap(fake, 'own', {
      onBeforeScreenshot: () => calls.push('before'),
      onAfterScreenshot: (_element: unknown, { path }: { path: string }) => calls.push(path),
    });

    expect(calls).toEqual([
      'default before',
      'default after',
      'before',
      `/work/app/cypress/screenshots/${fake.screenshots[1]?.name ?? ''}.png`,
    ]);
  });

  it('takes a name again in a retry of a Cypress that counts none', async () => {
    const fake = browser();
    delete fake.context.cypress()?.currentRetry;
    await snap(fake, 'cart');
    await expect(snap(fake, 'cart')).rejects.toThrow('"cart" is already used');

    fake.beforeEach();
    await snap(fake, 'cart');

    expect(fake.screenshots).toHaveLength(2);
  });

  it('refuses a name used twice in one test, and takes it again in another test and in a retry', async () => {
    const fake = browser();
    await snap(fake, 'cart');

    await expect(snap(fake, 'cart')).rejects.toThrow(
      'probaraSnap(): the name "cart" is already used in this test: screenshot names must be unique within a test',
    );

    fake.retry(1);
    await snap(fake, 'cart');
    fake.retry(0);
    fake.beforeEach(['Cart', 'removes an item']);
    await snap(fake, 'cart');
    expect(fake.screenshots).toHaveLength(3);
  });

  it('refuses a blank name and a wrong option', async () => {
    const fake = browser();

    await expect(snap(fake, ' ')).rejects.toThrow(
      'probaraSnap(): the name must be a non-blank string',
    );
    await expect(snap(fake, 'cart', { diff: 'loose' as never })).rejects.toThrow(
      'probaraSnap(): diff must be strict, sensitive, standard, tolerant or relaxed',
    );
    expect(fake.screenshots).toEqual([]);
  });

  it('takes nothing without the plugin, and says so once', async () => {
    const fake = browser(null);

    await snap(fake, 'cart');
    await snap(fake, 'checkout');

    expect(fake.screenshots).toEqual([]);
    expect(fake.sent).toEqual([]);
    expect(fake.warnings.filter((warning) => warning.includes('probaraSnap'))).toEqual([
      'cy.probaraSnap() takes no screenshot: the Cypress config registers no plugin of @probara/cypress-reporter (probaraNodeEvents)',
    ]);
  });

  it('takes nothing in cypress open, where no build is sent', async () => {
    const fake = browser(settingsOf({ snap: false }));

    await snap(fake, 'cart');

    expect(fake.screenshots).toEqual([]);
    expect(fake.sent).toEqual([]);
    expect(fake.warnings).toEqual([]);
  });
});
