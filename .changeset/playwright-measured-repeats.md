---
'@probara/playwright-reporter': minor
---

A new Playwright test is repeated by how long its first attempt took, as in the other reporters: take
`test` and `expect` from `@probara/playwright-reporter/repeats`, or join it to yours with `mergeTests`.
A test with the `test` of `@playwright/test` is still repeated by its timeout.
