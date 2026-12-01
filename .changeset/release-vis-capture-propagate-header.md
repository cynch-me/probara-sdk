---
'@probara/vis-capture': minor
'@probara/browser': patch
'@probara/angular': patch
'@probara/vis': patch
---

Publishes `propagateHeader` in `@probara/vis-capture`. `@probara/browser` 0.3.0 imports it, but `@probara/vis-capture` was not released with the server error replay link, so `@probara/browser` and `@probara/angular` 0.3.0 failed to build against the published 0.5.0 (`No matching export in "@probara/vis-capture" for import "propagateHeader"`). `@probara/browser`, `@probara/angular` and `@probara/vis` are released on the new `@probara/vis-capture`, so an app with both Vis and error monitoring still loads one capture engine.
