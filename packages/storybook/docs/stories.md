# Stories

What a story, a component or the preview says of its screenshots, under the `probara` key of its
parameters. Storybook merges them: a story wins over its component, and a component over the
preview. The `parameters` option of the [plugin](../README.md#options-of-the-plugin) and of the
[test runner](test-runner.md) comes before all of them.

```ts
// .storybook/preview.ts
import type { ProbaraStoryParameters } from '@probara/storybook';

const probara: ProbaraStoryParameters = {
  fitToContent: { padding: 8 },
  hide: ['.live-clock'],
};

export default {
  globalTypes: { theme: { description: 'Theme' } },
  initialGlobals: { theme: 'light' },
  parameters: {
    probara,
    viewport: {
      options: { phone: { name: 'Phone', styles: { width: '390px', height: '844px' } } },
    },
  },
};
```

## Parameters

<!-- parameters-table -->

| Parameter       | Default                      | What it does                                                                                                                                                                                                                                      |
| --------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `disable`       | `false`                      | `true` takes no screenshot of the story, not even the ones of its play function                                                                                                                                                                   |
| `modes`         | none                         | Render and capture the story once in each [mode](#modes)                                                                                                                                                                                          |
| `viewports`     | the size of the page         | Take a screenshot at each of these [sizes](#viewports)                                                                                                                                                                                            |
| `fitToContent`  | `{ padding: 16, zoom: 2 }`   | Capture the [content](#the-content-or-the-page) of the story; `false` captures the page                                                                                                                                                           |
| `fullPage`      | `true` when it is not fitted | `true` captures the whole page even of a fitted story. With `fitToContent: false`, `false` captures the viewport                                                                                                                                  |
| `mask`          | none                         | Paint a box over the elements of these CSS selectors                                                                                                                                                                                              |
| `maskColor`     | `#FF00FF`                    | The color of the boxes                                                                                                                                                                                                                            |
| `hide`          | none                         | Make the elements of these CSS selectors invisible, keeping their space                                                                                                                                                                           |
| `remove`        | none                         | Take the elements of these CSS selectors out of the layout                                                                                                                                                                                        |
| `css`           | none                         | CSS of the capture alone                                                                                                                                                                                                                          |
| `colorScheme`   | the one of the browser       | `light` or `dark`: what `prefers-color-scheme` says                                                                                                                                                                                               |
| `reducedMotion` | the one of the browser       | `true` makes `prefers-reduced-motion` say `reduce`, `false` the opposite                                                                                                                                                                          |
| `animations`    | `disabled`                   | `allow` leaves CSS animations and transitions running                                                                                                                                                                                             |
| `disableHover`  | `true`                       | Move the mouse off the page when it is over an element                                                                                                                                                                                            |
| `stabilize`     | every step but one           | The [steps](https://github.com/cynch-me/probara-sdk/blob/main/packages/vitest-reporter/docs/snap.md#what-probarasnap-does-before-the-capture) that hold the page still. `waitForAriaBusy` is off, so the story of a loading state can be captured |
| `timeout`       | `10000`                      | How long the page has to settle, in milliseconds                                                                                                                                                                                                  |
| `before`        | none                         | Called in the page before each capture: see [hooks](#hooks)                                                                                                                                                                                       |
| `after`         | none                         | Called in the page after each capture                                                                                                                                                                                                             |
| `ariaSnapshot`  | `false`                      | Capture the accessibility tree of the story too, under the same name                                                                                                                                                                              |
| `type`          | `png`                        | `png` or `jpeg`: the format of the image. The artifacts of a `jpeg` can count as changes                                                                                                                                                          |
| `quality`       | the one of the browser       | The quality of a `jpeg`, from 0 to 100                                                                                                                                                                                                            |
| `diff`          | the one of the project       | How different the images must be to count as a change: `strict`, `sensitive`, `standard`, `tolerant`, `relaxed`, or `{ detectors: [{ colorThreshold: 0.2, minDiffArea: '4px' }], antialiasing: 'subpixel' }`                                      |
| `tag`           | none                         | Tags of the screenshot                                                                                                                                                                                                                            |
| `description`   | none                         | What the screenshot shows, for its reviewer                                                                                                                                                                                                       |
| `locale`        | the `lang` of `<html>`       | The language of the page, such as `es-CO`                                                                                                                                                                                                         |
| `baseName`      | its own name                 | The [former ids](#names) of the story                                                                                                                                                                                                             |

A parameter this page does not list fails the story, so a misspelled one is not missed.

The `data-probara-snap` attributes work in a story as in any page: `data-probara-snap="blackout"`
paints an element over, for one.

`diff` took the place of `threshold`, which fails the story and says so. A description over 2,000 characters or a
tag over 128 is cut, with a warning. Each screenshot also carries the id, the tags, the component file and the mode
of its story.

## Coming from `parameters.chromatic`

The `modes`, `viewports`, `disable` and `disableSnapshot` of `parameters.chromatic` are read too, and the same setting under
`probara` wins. Brackets in the name of a mode become parentheses (`dark [beta]` is `dark (beta)`), and what is no mode or no
width is left out.

## Modes

A mode is a set of globals: the story is rendered again with them, play function included, and
captured. `viewport` is a global like any other. A mode has a name, which is part of the name of its
screenshot:

```ts
// src/Checkout.stories.ts
import { Button } from './Button';

export default {
  title: 'Checkout',
  component: Button,
  args: { label: 'Pay' },
  parameters: {
    probara: {
      modes: {
        light: { theme: 'light' },
        dark: { theme: 'dark', probara: { colorScheme: 'dark' } },
        phone: { theme: 'light', viewport: 'phone' },
      },
    },
  },
};

export const Default = {};

export const LightOnly = {
  parameters: {
    probara: { modes: { dark: { disabled: true }, phone: { disabled: true } } },
  },
};
```

- `probara` in a mode holds the parameters of that mode alone, all but `disable` and `modes`.
- `disabled: true` leaves out a mode the component or the preview set. A story whose modes are all
  disabled still runs, and is not captured.
- A story with modes is captured in its modes only. To keep the story as it is too, add a mode without
  globals.

A `viewport` is a name of `parameters.viewport.options`, one that comes with Storybook (`mobile1`,
`mobile2`, `tablet`, `desktop`), a device of Probara such as `iphone-16`, a width (`390`), or
`{ value: 'phone', isRotated: true }`. A name nothing defines fails the story.

## Viewports

`viewports` takes a screenshot at each size without rendering the story again, so a play function runs
once. The screenshots share one name: the viewport tells them apart. It takes sizes
(`{ width: 1280, height: 720 }`) and devices of Probara. A mode with a `viewport` keeps to it.

A story of Storybook 8 with `parameters.viewport.defaultViewport`, and `defaultOrientation: 'landscape'` to turn it, is visited by
the [test runner](test-runner.md) at that size, unless its `viewport` global or its mode says another.

## The content or the page

A story is captured fitted to its content: the element that holds it shrinks to it, with a padding
around, and is enlarged, so a small change shows and an empty page is not compared. Set
`fitToContent: false` for a story that is a whole page:

```ts
// src/Page.stories.ts
import { Button } from './Button';

export default {
  title: 'Page',
  component: Button,
  args: { label: 'Home' },
  parameters: { layout: 'fullscreen', probara: { fitToContent: false } },
};

export const Home = {};
```

`fitToContent: { zoom: 1 }` keeps the padding and captures the content at its own size.

What a story shows outside of that element is in the picture too: a dialog or a menu in a portal, or content with an absolute
position. A story that shows nothing at all fails, once `timeout` has passed.

## In the middle of a play function

A story is captured at the end of its play function. `probaraSnap` takes one more on the way:

```ts
// src/Menu.stories.ts
import { probaraSnap, type ProbaraStoryContext } from '@probara/storybook';
import { Button } from './Button';

export default { title: 'Menu', component: Button, args: { label: 'Open' } };

export const Opened = {
  play: async (context: ProbaraStoryContext) => {
    const button = context.canvasElement?.querySelector('button');
    await probaraSnap(context, 'closed');
    button?.click();
    await probaraSnap(context, 'button', { element: 'button', padding: 4 });
  },
};
```

This sends `menu--opened/closed`, `menu--opened/button` and `menu--opened`. Its options are the
parameters above, over the ones of the story, with `element` (a CSS selector) and `padding` to capture
one element. In a story with modes, it is taken in each mode. In Storybook itself it does nothing.

`element` takes the first match inside the story. When the story holds none, it takes the first one in
the rest of the page, so the menu or the dialog a story opens in a portal is found, and never what
Storybook itself keeps there. An element that is missing or shows nothing fails the story once `timeout` has passed.
`mask`, `hide` and `remove` apply to the whole page.

`isProbaraSnap()` says whether a story renders for a capture, to leave out what differs every time,
such as a random value or the animation of a library. Call it while the story renders.

## Hooks

`before` and `after` run in the page, around each capture, once the viewport is set. They receive
`{ storyId, mode, globals, canvasElement }`:

```ts
// src/Scrolled.stories.ts
import type { ProbaraStoryParameters } from '@probara/storybook';
import { Button } from './Button';

const probara: ProbaraStoryParameters = {
  before: ({ canvasElement }) => {
    canvasElement.querySelector('button')?.focus();
  },
};

export default { title: 'Scrolled', component: Button, args: { label: 'Focused' } };

export const Focused = { parameters: { probara } };
```

## Names

A screenshot is named by the id of its story: `button--primary`. A capture of a play function adds
`/<name>`, and a mode adds `[<mode>]`: `menu--opened/closed [dark]`. The browser, the viewport and the
color scheme are part of its identity, and not of its name.

Storybook makes the id from the title of the component and the name of the export. When one changes, the
screenshot is a new one, without a baseline, and the former one is gone. To keep the history, either
set the `id` of the component to the former one, as Storybook documents, or name the former id of the
story:

```ts
export const Primary = {
  parameters: { probara: { baseName: 'components-button--primary' } },
};
```

The mode and the name of a capture are added to it. Renaming a mode starts a new history.
