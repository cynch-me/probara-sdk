---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/jest-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/cucumber-reporter': minor
---

Reports say which execution of the CI job made them (`source.machine`, `PROBARA_MACHINE`, read from the CI),
so Probara never compares two legs of a matrix as attempts of one test. Name each leg with `variant`
(`PROBARA_VARIANT`) to give its tests a history of their own.
