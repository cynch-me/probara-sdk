---
'@probara/cli': patch
'@probara/vite-plugin': patch
'@probara/webpack-plugin': patch
'@probara/esbuild-plugin': patch
'@probara/rollup-plugin': patch
---

`probara sourcemaps inject` keeps the debug ID a bundler already wrote (ECMA-426, as `ng build` from
`@angular/build` 22 does) and adds the snippet that hands it to the Probara error monitoring SDK, instead
of skipping the file. `probara sourcemaps upload` reads the debug ID from `debugId` in a map as well as
`debug_id`.
