---
'@probara/playwright-reporter': minor
---

A test that Playwright interrupted, because `maxFailures` (`-x`) or Ctrl+C stopped the run, is reported as
skipped with the note `Interrupted: the run stopped before it ended`, as Playwright counts it. It was reported as
failed. An interrupted retry is not reported: the attempt that failed before it stands.
