---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
---

Two projects of one Playwright or Vitest config that run the same test send two screenshots, each with its project
(`test.project`): together they made Probara refuse the upload. A config with one project sends none. A screenshot that only
an earlier attempt of a retried test took is kept, with the number of that attempt.
