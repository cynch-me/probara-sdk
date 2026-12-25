---
'@probara/core': patch
'@probara/cli': patch
'@probara/playwright-reporter': patch
'@probara/vitest-reporter': patch
'@probara/cypress-reporter': patch
'@probara/storybook': patch
---

Probara Snap sends as many commits of the git history as the API takes, and no longer a fixed number. A shallow clone is
deepened to 1,000 commits at most.
