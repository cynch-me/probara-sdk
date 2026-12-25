---
'@probara/core': minor
'@probara/cli': patch
'@probara/cypress-reporter': patch
'@probara/jest-reporter': patch
'@probara/cucumber-reporter': patch
'@probara/playwright-reporter': patch
'@probara/storybook': patch
'@probara/vitest-reporter': patch
---

A Snap capture of an element that is missing, hidden or without a size fails with its selector instead of sending
an empty image. In a story, `element` is looked for in the story first and never matches what Storybook hides in
the page.

The packages no longer ship source maps that point to files they do not have, which Vite warned about.
`probara snap finalize` counts every screenshot the machines sent, ARIA snapshots included.
