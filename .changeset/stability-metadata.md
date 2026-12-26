---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/jest-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/cucumber-reporter': minor
---

Every report now says where it comes from, so Probara can tell a flaky test from a change that
broke it: the CI provider (GitHub Actions, GitLab CI, CircleCI, Azure Pipelines, Jenkins, Bitbucket
Pipelines, Buildkite, Travis CI, TeamCity, AWS CodeBuild, Google Cloud Build, Drone, Semaphore, and
Bamboo and Evergreen), the repository, branch, commit and author, the pull request, the workflow, the job and the shard. A
job of Depot CI is sent as GitHub Actions, whose workflows it runs, with the links of Depot. A pull request build reports the head commit of the pull request, not the temporary merge commit.
Outside a CI, the branch and the commit come from git. A CI without a run id warns: set
`PROBARA_CI_RUN_ID`. Each result carries its attempt, its error,
its file relative to the repository and the code owners of that file (`CODEOWNERS`).

A failed result carries the last 16,000 characters of what the test printed: `<system-out>` and
`<system-err>` in the imports, and the console in the Playwright, Jest, Vitest and Cypress reporters
with `captureOutput`, which stays off by default.

New options: `variant` (`PROBARA_VARIANT`), `codeowners` (`PROBARA_CODEOWNERS`), and in `source`
`ci`, `pullRequestUrl`, `ciJobUrl` and `shard`. A result can name the path its owners are looked up by (`ownersPath`). Each field of `source` has a `PROBARA_*` variable.
The `is_flaky` case field is gone: Probara works it out from the results.
