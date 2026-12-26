---
'@probara/core': minor
'@probara/playwright-reporter': minor
'@probara/jest-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cucumber-reporter': minor
'@probara/cypress-reporter': minor
---

The tests a project does not know yet can run several times, so a flaky one shows before it is merged. The
project turns it on in its stability settings. Vitest needs nothing else, Jest needs the setup file of the
reporter, Cucumber its plugin (`@probara/cucumber-reporter/plugin`), Cypress its support file
(`@probara/cypress-reporter/support`), and Playwright (1.62 or later)
`repeatNewTests: true` with `repeatEach: 11`. `PROBARA_REPEAT_NEW_TESTS=0` turns it off for a run.

A repeated test passes only with an attempt that is known to have passed: one that always throws, times out,
fails in a hook or skips itself fails the run. So does one that passes in one project and always fails in
another.

A test linked by a case id is new until one of its cases has a result. A test that cannot run twice opts
out: `probara.noRepeat()` in Jest, Vitest, Cypress and Playwright, the annotation `probara_no_repeat` in Playwright,
and the tag `@probara_no_repeat` in Cucumber.
