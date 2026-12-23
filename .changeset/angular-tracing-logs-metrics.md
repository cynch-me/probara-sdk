---
'@probara/angular': minor
---

`startSpan`, `logger` and `metrics` of `@probara/browser` are exported here too, and the HttpClient interceptor sends the trace in the `sentry-trace` and `baggage` headers instead of `probara-trace`. `tracePropagationTargets` now replaces the page's own origin instead of adding to it.
