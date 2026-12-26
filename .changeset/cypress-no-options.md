---
'@probara/cypress-reporter': patch
---

Fixed a Cypress config that sets no `reporterOptions`, as one configured only with `PROBARA_*` variables:
its tests were not reported, and each spec showed as one that failed to run.
