---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

Save the screenshots of a run now and send them later, for pipelines that cache their tests, such as Turborepo and Nx.
With `snapOutput` (`PROBARA_SNAP_OUTPUT`) a reporter writes them to a folder, without a token, and
`probara snap upload <folder>...` sends all that the reporter would have. It takes several folders at once, and refuses a
file that is missing or outside of the folder. Each build name and shard has its own folder: a run replaces its own and logs what another run left, and `probara snap upload`
logs which builds it sends, from which run.

`probaraSnap` and `probaraAriaSnapshot` of `@probara/playwright-reporter` work in a plain script too, with `output`.
