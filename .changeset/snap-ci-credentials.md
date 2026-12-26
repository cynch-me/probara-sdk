---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

Send Probara Snap screenshots from GitHub Actions without storing a token. A job with the permission `id-token: write`
signs in with its own identity, and the pull request of a fork as itself, once the Snap settings of the project allow it. On a release, a tag or a `repository_dispatch`, Probara answers the
branch and the pull request of the build when the job knows none. A `PROBARA_BRANCH` that is not the one of the job is
refused, not ignored.
A `PROBARA_API_TOKEN`, an app token or an upload key of the project, is always used first.

A job without a token and with the `snap` option sends only its screenshots, and its log says that the test results
were left out; the pull request of a fork that reports with its `GITHUB_TOKEN` sends both. `probara snap upload`, `skip`, `finalize` and `wait` sign in the same way.

The sign-in never follows a redirect, tries again after the `Retry-After` of a 429, and takes at most 30 seconds. A
renewal that fails does not end an upload while its token still works.
