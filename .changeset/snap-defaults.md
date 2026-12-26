---
'@probara/core': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
---

New option `snapDefaults` (`PROBARA_SNAP_DEFAULTS`, as JSON): the capture options of every `probaraSnap` of the run, such as
`hide`, `mask`, `css` and `stabilize`. An option of a capture wins over its default.
