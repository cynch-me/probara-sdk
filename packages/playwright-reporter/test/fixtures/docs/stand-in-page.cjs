// The `page` of the docs examples: CI has no browser, so the docs tests give every test a stand-in
// whose methods resolve (`goto`, `getByRole(...).click()`, `fill`...) and whose `screenshot()`
// returns a PNG (each call a file of its own: one byte follows the image). For `probaraSnap` it
// has a viewport, settles at once and is in the light color scheme. It stands for what the
// examples do with a page; what they report is real.
'use strict';

// A 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** The page side of a capture, which settles at once. */
const HELD = {
  hold() {},
  pending: () => [],
  fix() {},
  conceal() {},
  look: () => 'itself',
  facts: () => ({
    viewport: { width: 1280, height: 720 },
    document: { width: 1280, height: 720 },
    colorMode: 'light',
    mediaType: 'screen',
    url: 'https://shop.test/pages',
    userAgent: '',
  }),
  restore() {},
};

/** What tells a page, a frame and a handle from a locator, which has none of them. */
const NOT_OF_A_LOCATOR = ['viewportSize', 'parentFrame', 'ownerFrame'];

/**
 * A value that is callable, has every property, and resolves to undefined when awaited; as a locator of `page`, it is
 * captured like the page.
 */
function chain(page) {
  return new Proxy(function standIn() {}, {
    get(_target, property) {
      if (property === 'then') return (resolve) => resolve(undefined);
      if (NOT_OF_A_LOCATOR.includes(property)) return undefined;
      if (property === Symbol.toPrimitive) return () => 'locator';
      if (property === 'page') return () => page;
      if (property === 'screenshot') return page.screenshot;
      if (property === 'elementHandle') return async () => ({ ownerFrame: async () => page });
      if (property === 'elementHandles') return async () => [];
      if (property === 'ariaSnapshot') return async () => '- document';
      return chain(page);
    },
    apply() {
      return chain(page);
    },
  });
}

function standInPage() {
  let screenshots = 0;
  const page = new Proxy(
    {},
    {
      get(_target, property) {
        // Not a promise itself: fixtures hand it over as it is.
        if (property === 'then') return undefined;
        if (property === 'screenshot') {
          return async () => {
            screenshots += 1;
            return Buffer.concat([PNG, Buffer.from([screenshots])]);
          };
        }
        if (property === 'viewportSize') return () => ({ width: 1280, height: 720 });
        if (property === 'evaluateHandle') {
          return async () => ({
            evaluate: async (run, argument) => run(HELD, argument),
            dispose: async () => undefined,
          });
        }
        if (property === 'evaluate') return async () => undefined;
        return chain(page);
      },
    },
  );
  return page;
}

module.exports = { standInPage };
