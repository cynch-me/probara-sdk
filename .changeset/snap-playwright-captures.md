---
'@probara/playwright-reporter': minor
---

`probaraSnap` captures an element, a locator or a frame, with `before` and `after` hooks, and
`probaraAriaSnapshot` captures ARIA snapshots. `snapBuildName` can choose
a build per test. With `--repeat-each`, each repetition keeps its own screenshots: together they made Probara
refuse the upload. `snapScreenshots` (`PROBARA_SNAP_SCREENSHOTS`) sends the screenshots Playwright takes by itself. The reporter warns when Chromium runs without `--disable-lcd-text` and `--font-render-hinting=none`.
