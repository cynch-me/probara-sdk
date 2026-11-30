---
'@probara/browser': minor
'@probara/node': minor
'@probara/angular': minor
---

Release health sessions, as in Sentry's SDKs, with the `autoSessionTracking` option (on unless
false). The browser SDK sends a `session` for each page load and history navigation, updated by
its first error and when an unhandled error crashes it. The Node SDK counts each request run
through the Express or Hono middleware as exited, errored or crashed, and sends the counts per
minute as `sessions` every minute, on `flush()` and on `close()`. Sessions are never sent
without a release, and `X-Probara-Rate-Limits` stops them under the `session` category.
