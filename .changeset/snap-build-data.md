---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

A Probara Snap build says more of its run: the title and the author of the commit, the commit the CI built apart
from the head of the pull request, the CI with its run and attempt, the pull requests of a merge queue, the
result of the tests of each shard, and the `baseName` of a renamed screenshot. With them, **Re-run failed jobs**
of GitHub Actions keeps the screenshots of the shards that did not run again.

New options `snapMode`, `snapSubset`, `snapSkipped`, `snapReferenceBranch` and `snapReferenceCommit`, with their
`PROBARA_SNAP_*` variables. A run of only the changed, the related or the last failed tests is sent as a subset on
its own, so the screenshots it does not take are not removed ones.

Without a base branch from the CI or an option, the one of the Snap settings of the project is used. When
Probara refuses a job that disagrees with the build it joins, the log names what differs.

`@probara/core` exports `resolveSnapSubset`, `snapUploadSettings`, `findSnapBuild` and the type
`SnapAdapterOptions`. The summary of `uploadSnapScreenshots` has two more statuses, `skipped` and `dry-run`.
