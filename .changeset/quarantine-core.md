---
'@probara/core': minor
---

Quarantine: `reporter.complete(outcome)` takes the failures of the run and everything else that
failed, reads which tests Probara quarantined, and says in `summary.quarantine` whether the exit code
may be 0. It may only when every failure is a quarantined test, nothing else failed, and Probara
recorded those failures. `quarantine: false` (`PROBARA_QUARANTINE=0`) turns it off and `'dry-run'`
only says what it would do. `loadRepeatPlan` and `createNewTestRepeater` read which tests are new to
the project and how often to repeat them.
