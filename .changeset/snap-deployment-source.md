---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

Probara Snap knows the commit, the branch and the pull request of the `deployment`, `deployment_status` and
`repository_dispatch` runs of GitHub Actions, such as the ones that follow a deployment of Vercel. The pull request is looked
up with `GITHUB_TOKEN`. A job that signs in with its identity, without a token, gets both from Probara.
A commit that is not checked out never takes the name of the branch that is.
