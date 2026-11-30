---
'@probara/node': minor
---

Errors during test runs: the Express and Hono middleware read the `probara-test-context` request
header (`run_ulid=<ULID>;automation_key=<percent-encoded key>`) that the test context of the
Probara Playwright and Cypress reporters adds, and attach it to the events captured within that
request as `contexts.probara_test`. A malformed header is ignored.
