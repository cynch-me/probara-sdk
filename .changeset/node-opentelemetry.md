---
'@probara/node': minor
---

OpenTelemetry: `enableOpenTelemetrySetup` records the spans libraries start through `@opentelemetry/api`, `openTelemetryIntegration()` links errors, logs, metrics and check-ins to the span active in the OpenTelemetry SDK of the app, and `getOtlpTracesEndpoint(dsn)` gives an exporter its address and headers.
