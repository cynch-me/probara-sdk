---
'@probara/core': minor
---

The test context for the reporters: `openRunEarly(options)` opens the run of a report before its
tests start (the run the options reuse, else one created now that the report goes into and closes,
through `reportIntoCreatedRun`), and `testContextHeader`, `TEST_CONTEXT_HEADER` and
`TEST_CONTEXT_GLOBAL` (also in `@probara/core/browser`) tell the app under test which test runs.
