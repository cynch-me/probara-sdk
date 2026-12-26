---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
---

Probara Snap knows the pull request, the head commit and the branch of a build on more CI providers:
the pull or merge request of GitLab CI, CircleCI, Azure Pipelines, Jenkins, Bitbucket Pipelines and
Buildkite, the `pull_request_target`, `workflow_run` and `check_run` events of GitHub Actions, the open
pull request of a GitHub push (with `GITHUB_TOKEN`), and Travis CI, Bitrise and Heroku CI. Without a CI
it takes the commit and the branch git has checked out. A commit of a SHA-256 repository is taken too. `PROBARA_SNAP_BASE_BRANCH` and
`PROBARA_SNAP_PULL_REQUEST` override what is detected, as do `snapBaseBranch` and `snapPullRequest` in
the reporters and `--commit`, `--branch`, `--base-branch` and `--pull-request` in `probara snap upload`.
