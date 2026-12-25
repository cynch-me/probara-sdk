---
'@probara/core': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cucumber-reporter': minor
'@probara/cypress-reporter': minor
---

The tags a test has in its own tool reach its case without a helper: those of a Playwright test, of a Cucumber
feature, rule, scenario or examples, and of the configuration of a Cypress test (`{ tags: '@smoke' }`), as
those of a Vitest test already did. The leading `@` is dropped, and case ids and Probara's own tags are left
out. A case that exists gets the tags it does not have, and a report never removes one.
