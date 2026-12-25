---
'@probara/@probara/core': minor
'@probara/@probara/cli': minor
'@probara/@probara/playwright-reporter': minor
'@probara/@probara/jest-reporter': minor
'@probara/@probara/vitest-reporter': minor
'@probara/@probara/cypress-reporter': minor
'@probara/@probara/cucumber-reporter': minor
---

A pull request from a fork can report its results in GitHub Actions, where it gets no API token. The
job exchanges its own `GITHUB_TOKEN` (or `PROBARA_GITHUB_TOKEN`, or the `githubToken` option) for a
short credential that reads which tests are quarantined and sends the results of that workflow run.
The project must accept reports from forks. When Probara refuses, one warning says so and the exit
code of the tests stays. An API token always wins.
