---
'@probara/node': minor
---

Tracing, logs and metrics: `startSpan` and its variants with `tracesSampleRate` or `tracesSampler`, `logger` and `metrics`, with typed attributes, `ignoreSpans`, `beforeSendSpan`, `beforeSendLog` and `beforeSendMetric`. Outgoing `fetch` requests carry the current trace, to every URL unless `tracePropagationTargets` is set, and `dataCollection` decides on the headers, cookies, query parameters, bodies, local variables and source lines events carry.

The trace of a request now travels in the `sentry-trace` and `baggage` headers instead of `probara-trace`, and in `traceparent` too with `propagateTraceparent`: update the browser and the server SDK together, and allow `sentry-trace, baggage` in the CORS configuration of APIs on another origin.

`PROBARA_DSN`, `PROBARA_TRACES_SAMPLE_RATE` and `PROBARA_DEBUG` set the options of the same name, `PROBARA_TRACE` and `PROBARA_BAGGAGE` the trace a process goes on with, and an HTML response no shared cache keeps carries its trace in `Server-Timing`. The secrets in the URLs of headers such as `referer` and `location` are replaced by `[Filtered]`.
