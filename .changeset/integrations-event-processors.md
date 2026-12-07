---
'@probara/browser': minor
'@probara/node': minor
'@probara/angular': patch
---

Integrations and event processors: the `integrations` and `defaultIntegrations` options, `addIntegration`, `addEventProcessor` and `scope.addEventProcessor`; events list the integrations in `sdk.integrations`, and Node events their package in `sdk.packages`. `debug: true` logs the start, the integrations and each event sent with Probara's answer. `captureEvent` keeps breadcrumbs given as a list. The browser's per-minute event cap is the new `maxEventsPerMinute` option, 10 unless given.
