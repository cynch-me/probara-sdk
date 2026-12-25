---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/jest-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/cucumber-reporter': minor
---

A pull request from a fork can report its results in GitHub Actions, where it gets no API token. The
job exchanges its own `GITHUB_TOKEN` (or `PROBARA_GITHUB_TOKEN`, or the `githubToken` option) for a
short credential that reads which tests are quarantined and sends the results of that workflow run.
The project must accept reports from forks. When Probara refuses, one warning says so and the exit
code of the tests stays. An API token always wins.
