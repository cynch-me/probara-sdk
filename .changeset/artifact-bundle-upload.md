---
'@probara/cli': minor
---

`probara sourcemaps upload --bundle` sends the built files and their maps as artifact bundles (a zip with a manifest) for `--release` and the new `--dist`. Maps need no debug ID there: Probara matches them by release, dist and URL.
