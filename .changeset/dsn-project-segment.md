---
'@probara/browser': patch
'@probara/node': patch
'@probara/angular': patch
---

A DSN may end in a numeric project segment (`https://<key>@<host>/1`), the form Probara now shows so Sentry SDKs accept the same DSN. The segment is ignored: events still go to `/api/v1/public/errors/envelope`. Release this before or with the Probara change that shows the new DSN.
