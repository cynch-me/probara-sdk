---
'@probara/core': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

New option `snapFailOnUploadFailure` (`PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE`): the run fails when its Probara Snap
screenshots could not be sent, for whatever reason: a refused upload, no token or project, or a wrong Snap option. The log says why. Every test keeps its own result. Quarantine never excuses such a run, under `probara run` either. It is off by default.
