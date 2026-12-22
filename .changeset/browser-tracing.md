---
'@probara/browser': minor
---

`browserTracingIntegration` traces the page by itself: its load and navigations, its `fetch` and `XMLHttpRequest` requests, its resources, long animation frames and long tasks, and its web vitals (LCP, CLS, INP, TTFB, FCP and FP) with the elements that caused them. Each trace is linked to the one before it. `startBrowserTracingPageLoadSpan` and `startBrowserTracingNavigationSpan` let a router name its routes, and `userTimingIntegration`, `elementTimingIntegration` and `interactionsIntegration` add marks and measures, element timings and clicks. An app that does not import them does not carry their code.
