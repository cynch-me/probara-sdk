---
'@probara/@probara/core': minor
'@probara/@probara/playwright-reporter': minor
'@probara/@probara/jest-reporter': minor
'@probara/@probara/vitest-reporter': minor
'@probara/@probara/cucumber-reporter': minor
---

The tests a project does not know yet can run several times, so a flaky one shows before it is merged. The
project turns it on in its stability settings. Vitest needs nothing else, Jest needs the setup file of the
reporter, Cucumber its plugin (`@probara/cucumber-reporter/plugin`), and Playwright (1.62 or later)
`repeatNewTests: true` with `repeatEach: 11`. `repeatNewTests: false` (`PROBARA_REPEAT_NEW_TESTS=0`) turns
it off for a run.
