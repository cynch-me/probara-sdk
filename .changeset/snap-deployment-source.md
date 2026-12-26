---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

Probara Snap knows the commit, the branch and the pull request of the `deployment`, `deployment_status` and
`repository_dispatch` runs of GitHub Actions, such as the ones that follow a deployment of Vercel. The branch of a
deployment is `deployment/<environment>`, so the preview of a commit of the default branch is never its baseline. The pull
request is looked up with `GITHUB_TOKEN`; a job that signs in without a token sends its deployment without one.
A commit that is not checked out never takes the name of the branch that is.
