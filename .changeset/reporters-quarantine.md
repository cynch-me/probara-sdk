---
'@probara/@probara/playwright-reporter': minor
'@probara/@probara/jest-reporter': minor
'@probara/@probara/vitest-reporter': minor
'@probara/@probara/cucumber-reporter': minor
'@probara/@probara/cypress-reporter': minor
---

A failure of a test quarantined in Probara no longer fails the job. When nothing but quarantined tests
failed, Playwright, Jest, Vitest and Cucumber exit 0; Cypress does with `probara run -- cypress run`. Any
other failure (a hook, a file that does not load, an unhandled error, a bail), or a Probara that cannot be
reached, keeps the exit code. `quarantine: false` (`PROBARA_QUARANTINE=0`) turns it off, and
`quarantine: 'dry-run'` only logs what it would do.
