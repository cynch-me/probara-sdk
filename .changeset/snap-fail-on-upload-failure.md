---
'@probara/core': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

New option `snapFailOnUploadFailure` (`PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE`): the run fails when its Probara Snap
screenshots could not be sent, and the log says why. Every test keeps its own result. It is off by default.
