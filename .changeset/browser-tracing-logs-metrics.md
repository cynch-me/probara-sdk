---
'@probara/browser': minor
---

Tracing, logs and metrics: `startSpan` and its variants with `tracesSampleRate` or `tracesSampler`, `logger` and `metrics`, with typed attributes, `ignoreSpans`, `beforeSendSpan`, `beforeSendLog` and `beforeSendMetric`. An app that only reports errors does not carry their code; without a bundler, load `dist/probara.browser.telemetry.min.js` for them.

The trace of a request now travels in the `sentry-trace` and `baggage` headers instead of `probara-trace`, and in `traceparent` too with `propagateTraceparent`: update the browser and the server SDK together, and allow `sentry-trace, baggage` in the CORS configuration of APIs on another origin. `tracePropagationTargets` now replaces the page's own origin instead of adding to it, and its strings match any part of the URL. `traceHeadersFor` replaces `traceHeaderFor`.
