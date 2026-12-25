---
'@probara/playwright-reporter': minor
---

`probaraSnap` captures an element, a locator or a frame, with `before` and `after` hooks, and
`probaraAriaSnapshot` captures ARIA snapshots, which Probara Snap does not take yet. `snapBuildName` can choose
a build per test. With `--repeat-each`, only the first repetition is sent: all of them made Probara refuse the
upload. The reporter warns when Chromium runs without `--disable-lcd-text` and `--font-render-hinting=none`.
