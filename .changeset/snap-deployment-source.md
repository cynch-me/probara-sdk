---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

Probara Snap knows the commit, the branch and the pull request of the `deployment_status` and `repository_dispatch` runs of
GitHub Actions, such as the ones that follow a deployment of Vercel. The pull request is looked up with `GITHUB_TOKEN`.
A commit that is not checked out never takes the name of the branch that is.
