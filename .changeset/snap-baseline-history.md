---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
---

A Probara Snap build of a branch without a pull request is compared with the default branch, and no
longer with an earlier build of its own branch, which hid changes nobody had accepted. In a checkout of
the test merge of a pull request, the baseline is the commit of the base branch that was merged. One
warning says when the git history cannot be read and the build may get no baseline.
