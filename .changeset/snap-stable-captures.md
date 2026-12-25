---
'@probara/core': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
---

`probaraSnap` holds the page still before a Probara Snap screenshot: it waits for fonts, images and
`aria-busy` elements, pauses GIFs and SVG animations, and hides carets and scrollbars. A page that does not
settle in 10 seconds fails the call with what is pending; `stabilize` and `timeout` change it. Expect
differences against baselines taken before.

New options: `viewports`, `padding`, `clip`, `maskColor`, `css`, `animations`, `diff`, `tag`, `description`,
`locale` and `baseName`, and the attribute `data-probara-snap` (`transparent`, `removed`, `blackout`).
Probara Snap does not take `diff`, `tag`, `description` and `baseName` yet: they are left out with a warning.

`@probara/core` exports `createSnapPage`, `settleSnapPage` and `checkSnapOptions` for adapters, in place of
`checkSnapThreshold`, `snapStabilizingCss`, `SNAP_HIDE_ATTRIBUTE` and `SNAP_MASK_ATTRIBUTE`.
