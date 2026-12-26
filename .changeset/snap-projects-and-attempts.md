---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
---

Two projects of one Playwright or Vitest config that run the same test send two screenshots, each with its project
(`test.project`): together they made Probara refuse the upload. A project with a name is sent also when the config has only one, so adding a second keeps the history of the first. A screenshot that only
an earlier attempt of a retried test took is kept, with the number of that attempt.
