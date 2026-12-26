---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/jest-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/cucumber-reporter': minor
---

Send the result statuses of your organization. `statusMapping` and `statusFilter` take the slug of any status, and a key of the mapping can be the framework's own name of one (`timedOut=environment`). A test sets its own status with `probara.status('known_issue')`, a `probara_status` annotation or property, or a `@probara_status:known_issue` tag. A slug your organization does not have is sent as the original status, with a warning.
