---
'@probara/browser': minor
'@probara/node': minor
'@probara/angular': minor
---

Event attachments, as in Sentry's SDKs. `addAttachment({ filename, data, contentType })` and
`scope.addAttachment` send a file with every later event of the scope, and
`captureException(error, { attachments })` with that event only, as envelope `attachment` items.
A file over 2 MB, and the files past 5 MB for one event, are left out.
