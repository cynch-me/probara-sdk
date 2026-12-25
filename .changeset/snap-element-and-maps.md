---
'@probara/core': minor
'@probara/cli': patch
'@probara/cypress-reporter': minor
'@probara/jest-reporter': patch
'@probara/cucumber-reporter': patch
'@probara/playwright-reporter': minor
'@probara/storybook': minor
'@probara/vitest-reporter': minor
---

A Snap capture of an element that is missing or shows nothing waits for it up to `timeout`, then fails with its selector
instead of sending an empty image. An element without a box of its own is captured as far as its content shows, and a story with
its portals and its absolute content. `timeout` over 4 seconds now works in `cy.probaraSnap`. In a story, `element` is looked for in the story first and never matches what Storybook hides in
the page.

The packages no longer ship source maps that point to files they do not have, which Vite warned about.
`probara snap finalize` counts every screenshot the machines sent, ARIA snapshots included.
