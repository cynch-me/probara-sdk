---
'@probara/angular': minor
'@probara/browser': minor
---

Under `provideProbara`, `browserTracingIntegration` names the page load and the navigations after the route of the Angular router, with a span for the work of the router. `TraceDirective`, `TraceClass` and `TraceMethod` record the mount of elements and components and the calls of methods. `provideProbara` starts nothing on a server that renders the app, instead of failing.

`setBrowserTracingRoute` of `@probara/browser` lets any router name the open page load or navigation once it knows the route.
