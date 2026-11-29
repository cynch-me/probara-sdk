---
'@probara/cypress-reporter': minor
---

Errors during test runs: `import '@probara/cypress-reporter/test-context'` in the support file asks
the plugin, before each test of a `cypress run`, for the run the results go into and the key the
test is reported with, then sets `globalThis.__PROBARA_TEST_CONTEXT__ = { runUlid, automationKey }`
on every window the test loads and adds the `probara-test-context` header to every request of the
app, so `@probara/browser` and `@probara/node` link the app's errors to that test's result. The
plugin creates the run at the first test that asks. Without the plugin or its configuration,
nothing is added and no test fails.
