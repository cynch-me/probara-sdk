---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

A run that takes no screenshot can send its Probara Snap build all the same, in which every screenshot of the baseline
is removed: `snapAllowEmpty` (`PROBARA_SNAP_ALLOW_EMPTY`) in the reporters, `--allow-empty` in `probara snap upload`.
