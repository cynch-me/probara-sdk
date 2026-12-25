---
'@probara/core': minor
---

Quarantine: `reporter.complete(outcome)` takes the failures of the run and everything else that
failed, reads which tests Probara quarantined, and says in `summary.quarantine` whether the exit code
may be 0. It may only when every failure is a quarantined test, nothing else failed, and Probara
recorded those failures. `quarantine: false` (`PROBARA_QUARANTINE=0`) turns it off and `'dry-run'`
only says what it would do. Each test of the decision has the message of its error, and its
`caseDisplayId` and `url` when its case is known. `summary.failedTests` lists the tests that failed in
the end, and `linkFailedTests` reads the cases of the run to name the case of each one. The
quarantined tests are those of the repository the results come from, and of the environment and
configurations they go to, or of the reused run. `loadRepeatPlan` and `createNewTestRepeater` read which tests are new to
the project and how often to repeat them. `previewQuarantine` decides without sending anything, and
a reporter under `probara run --dry-run` does the same. An adapter that prints the exit code itself sets
`logsExitCode: false` in the outcome.
