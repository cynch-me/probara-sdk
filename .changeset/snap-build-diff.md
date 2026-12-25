---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

Say how the screenshots of a whole run are compared, without changing the settings of the project: `snapDiff`
(`PROBARA_SNAP_DIFF`) in the reporters and `--diff` in `probara snap upload`. The `diff` of a screenshot wins.
