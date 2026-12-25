---
'@probara/core': minor
'@probara/vitest-reporter': minor
'@probara/playwright-reporter': minor
---

In browser mode, `probaraSnap` captures an element, a `clip` or a full page that does not fit in the frame of the
test at its real size, and calls `after` once each capture is taken, as documented.

For adapters: `@probara/vitest-reporter/browser` and `@probara/playwright-reporter/capture` give the capture
without the reporter, and a screenshot can carry the `story` it shows, which Probara Snap does not take yet.
