# Coming from another tool

Modes, hooks and tags work here as in other visual testing tools for Storybook. Most of a move is
renaming a key of the parameters.

1. Set the [Vitest plugin](../README.md#set-it-up) or the [test runner](test-runner.md) up.
2. Move the parameters of your current tool under `probara`, in the preview, the components and the
   stories. The modes, viewports and disabling of `parameters.chromatic` work [as they are](stories.md#coming-from-parameterschromatic).
3. Run it once on your main branch: its screenshots are the first baselines. The ones of another tool
   are not imported, since each tool renders and fits a story its own way.
4. Remove the former tool, its parameters and its job.

| What you have                                      | Here                                                                                                  |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Modes: globals by name, with `disabled`            | `modes`, the same shape. See [modes](stories.md#modes)                                                |
| A list of viewports or widths                      | `viewports: [{ width: 390, height: 844 }]`, or a mode with `viewport` for each                        |
| A parameter that turns the snapshot of a story off | `disable: true`, or `tags: { exclude: ['no-snap'] }` in the plugin                                    |
| A crop to the root element                         | On by default. See [the content or the page](stories.md#the-content-or-the-page)                      |
| A delay before the capture                         | Seldom needed: the page is waited for. Else wait in the play function                                 |
| Ignored selectors                                  | `mask`, `hide` or `remove`, or `data-probara-snap="blackout"` on the element                          |
| A diff threshold per story                         | `diff`, a preset such as `tolerant` or `{ detectors: [{ colorThreshold: 0.2, minDiffArea: '4px' }] }` |
| Forced colors or reduced motion                    | `colorScheme` and `reducedMotion`                                                                     |
| A snapshot taken in a play function                | `probaraSnap(context, name)`. See [play functions](stories.md#in-the-middle-of-a-play-function)       |
| A check that the story renders for a capture       | `isProbaraSnap()`                                                                                     |
