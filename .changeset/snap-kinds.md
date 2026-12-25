---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

Probara Snap builds hold more than images: ARIA snapshots, shown with the screenshot they were taken with, texts, and
the screenshots of failed tests. A screenshot also carries its `description`, its tags, its locale, the trace of its
test, its story, and the repetition of the test it is of. What is over a limit is cut or left out with a warning, long names too, and past the 5,000
files of a job the last traces, then the last ARIA snapshots.

`@probara/core` adds `getSnapScreenshotFile` to its client, which downloads any screenshot, texts too, and the fields
`kind`, `parentName`, `repeat` and `trace` of a screenshot. Playwright sends its screenshots of failures when the run
takes part in Probara Snap, and Cypress when `snapScreenshots` is on.
