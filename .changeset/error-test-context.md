---
'@probara/browser': minor
---

Errors during test runs: the SDK attaches `globalThis.__PROBARA_TEST_CONTEXT__`
(`{ runUlid, automationKey }`, set by the test context of the Probara Playwright and Cypress
reporters) to every event built while it is set, as `contexts.probara_test`. A malformed value is
ignored.
