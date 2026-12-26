---
'@probara/core': patch
'@probara/cypress-reporter': minor
---

`@probara/cypress-reporter` works from Cypress 12.0.0 on; it needed 15.10.0. On Cypress 12 the plugin has to be registered,
since the Node.js inside that Cypress cannot send the results by itself.
