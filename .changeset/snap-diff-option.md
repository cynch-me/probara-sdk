---
'@probara/core': minor
'@probara/cli': minor
'@probara/playwright-reporter': minor
'@probara/vitest-reporter': minor
'@probara/cypress-reporter': minor
'@probara/storybook': minor
---

**Breaking:** the `threshold` of a Probara Snap screenshot is gone, in the options of `probaraSnap`, the parameters of a
story, the `.probara.json` files of `probara snap upload` and the screenshots of `uploadSnapScreenshots`. It is an
error now. Use `diff` in its place, with a preset or detectors:

```diff
- await probaraSnap(page, 'checkout', { threshold: 0.2 });
+ await probaraSnap(page, 'checkout', { diff: 'sensitive' });
```

The presets are `strict`, `sensitive`, `standard`, `tolerant` and `relaxed`. For a value of your own, write
`diff: { detectors: [{ colorThreshold: 0.2, minDiffArea: '4px' }] }`.
