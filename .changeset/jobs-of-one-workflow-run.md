---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/jest-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cucumber-reporter': minor
'@probara/cypress-reporter': minor
---

The jobs of one GitHub Actions workflow run report into one run with nothing to set up: a job that ends
after another one closed the run opens it again, also when the first one uploaded files.
The test context (`/test-context`) gives every job the shared run, too. `PROBARA_CLOSE_RUN=false` with a final
`probara run close` is optional. Only a run that somebody closed while it was open, in Probara or by its ULID, or
aborted refuses a job (409 `ci_run_closed`), and the message says so.
