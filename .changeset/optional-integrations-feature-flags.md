---
'@probara/browser': minor
'@probara/node': minor
'@probara/vite-plugin': minor
'@probara/webpack-plugin': minor
'@probara/esbuild-plugin': minor
'@probara/rollup-plugin': minor
'@probara/cli': patch
---

Feature flags and optional integrations. `addFeatureFlag` and `createOpenFeatureHook` list the last 100 evaluated flags in `contexts.flags`. New integrations: `extraErrorDataIntegration`, `rewriteFramesIntegration`, `zodErrorsIntegration` and `thirdPartyErrorFilterIntegration` in both SDKs, `contextLinesIntegration` for inline scripts in the browser, and `captureConsoleIntegration` in Node. The bundler plugins take an `applicationKey` that `thirdPartyErrorFilterIntegration` reads.
