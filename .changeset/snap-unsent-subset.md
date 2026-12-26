---
'@probara/core': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
---

Warn when a run of a part of the tests took no screenshot and sent no Probara Snap build, since a check that requires
one would wait for good. The warning names the option that sends it.
