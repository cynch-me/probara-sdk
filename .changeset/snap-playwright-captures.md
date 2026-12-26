---
'@probara/playwright-reporter': minor
---

`probaraSnap` captures an element, a locator or a frame, with `before` and `after` hooks, and
`probaraAriaSnapshot` captures ARIA snapshots. `snapBuildName` can choose
a build per test. With `--repeat-each`, each repetition keeps its own screenshots: together they made Probara
refuse the upload. Of a new test repeated by `repeatNewTests`, one of each screenshot is sent, from the first copy that took it. `snapScreenshots` (`PROBARA_SNAP_SCREENSHOTS`) sends the screenshots Playwright takes by itself, in the order of the pages of each test. A page without a viewport, such as an Electron window, says the size of its window. The reporter warns when Chromium runs without `--disable-lcd-text` and `--font-render-hinting=none`.
