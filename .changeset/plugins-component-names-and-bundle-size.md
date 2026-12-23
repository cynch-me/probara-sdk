---
'@probara/vite-plugin': minor
'@probara/webpack-plugin': minor
'@probara/rollup-plugin': minor
'@probara/esbuild-plugin': minor
---

`reactComponentAnnotation: { enabled, ignoredComponents }` names the React components of your `.jsx` and `.tsx` files in the page's HTML, so breadcrumbs, interactions and replays say `PayForm "Pay"` instead of a CSS selector. It is off unless enabled.

`bundleSizeOptimizations: { excludeDebugStatements, excludeReplayWorker }` leaves the debug messages and the replay compression worker of `@probara/browser` out of the bundle, with the version of the SDK released with it or a later one.
