---
'@probara/core': patch
'@probara/cli': patch
'@probara/playwright-reporter': patch
'@probara/vitest-reporter': patch
'@probara/cypress-reporter': patch
'@probara/jest-reporter': patch
'@probara/cucumber-reporter': patch
---

Only the pull request of a fork exchanges its `GITHUB_TOKEN` to report. A pull request of the repository itself without
`PROBARA_API_TOKEN` did it too, and was told that Probara refuses its fork. The message now says that such a job can
have the secret.
