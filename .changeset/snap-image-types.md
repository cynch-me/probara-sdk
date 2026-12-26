---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/storybook': minor
---

Probara Snap takes PNG, JPEG, WebP, AVIF and GIF images of up to 50 MiB. `probaraSnap` in Playwright, in Vitest with the
Playwright provider, and in Storybook takes `type: 'jpeg'` and its `quality`.

`probara snap upload` sends every image of the directory, a `.aria.yml` file as the ARIA snapshot of the image of the same
name, and the texts `--files` names. `probara snap download` writes each file with the extension of its type.
