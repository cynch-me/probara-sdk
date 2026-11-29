---
'@probara/playwright-reporter': minor
---

Errors during test runs: `import { test, expect } from '@probara/playwright-reporter/test-context'`
gives every page of a test `globalThis.__PROBARA_TEST_CONTEXT__ = { runUlid, automationKey }` and
`request`, its page navigations and its requests to the page's own origin the `probara-test-context`
header (requests to other origins go out unchanged, so it never causes a CORS preflight), with the
run the reporter reports into and the key it sends the test with, so `@probara/browser` and
`@probara/node` link the app's errors to that test's result. When a test file uses it, the reporter
creates the run as the tests begin and hands it to the workers through `PROBARA_TEST_CONTEXT_FILE`.
Without the reporter or its configuration, nothing is added and no test fails.
