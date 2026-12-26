# @probara/storybook

Visual tests of your Storybook without writing a test: a screenshot of every story, in every mode,
sent to [Probara Snap](https://github.com/cynch-me/probara-sdk/blob/main/packages/vitest-reporter/docs/snap.md)
as one build of the commit. Probara compares each one with its baseline and shows the changes for
review. A change never fails a story or the run.

There are two ways in, with the same parameters, names and screenshots:

- **The Vitest addon of Storybook** (recommended): a plugin next to `storybookTest()`. This page.
- **The test runner of Storybook** (`@storybook/test-runner`), which visits a Storybook that is
  already built or running: [Test runner](docs/test-runner.md).

It needs Node 22.12 or later, and:

| Way in        | Storybook       | Also                                                                                                                                      |
| ------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Vitest plugin | 9.1.14 or later | `@storybook/addon-vitest` of the same version, and Vitest 4 or 5 in browser mode with the Playwright provider. Storybook 9 takes Vitest 4 |
| Test runner   | 8.0 or later    | `@storybook/test-runner` 0.17 or later, the one [for your Storybook](docs/test-runner.md)                                                 |

Before Storybook 10 the addon needs a setup file that calls `setProjectAnnotations`, as its own guide
says. Storybook 8 has no Vitest addon this plugin works with: use the test runner.

## Set it up

Set the [Vitest addon](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon) up
first, so `npx vitest run` runs your stories. Then install the package:

```sh
npm install --save-dev @probara/storybook
```

Add the plugin after `storybookTest()`:

```ts
// vitest.config.ts
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { probaraStorybook } from '@probara/storybook/vitest';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        plugins: [storybookTest({ configDir: '.storybook' }), probaraStorybook()],
        test: {
          name: 'storybook',
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
});
```

Give the job the token and the project, and run the stories:

```sh
export PROBARA_API_TOKEN=prb_...
export PROBARA_PROJECT=SHOP
npx vitest run --project=storybook
```

In GitHub Actions the job can sign in without a token, with the permission `id-token: write`, and so can the pull
request of a fork. With the Vitest plugin, also set `snap: true` in the options of the reporter
(`PROBARA_SNAP=true`). See
[credentials in CI](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/ci/snap.md#credentials).

The last log line is the page of the build:
`[probara] Sent 12 screenshots to the Snap build #1 (12 new files): https://app.probara.net/projects/SHOP/snap/01JD2K7M9Q4V6X8Z0B3C5E7G9H`.

Each story is captured once its play function ended. A story that fails sends its whole page as it was then,
as the failure of its test (`button--primary (failed)`), and is not compared. A run that watches, as the one of the
Storybook interface, captures nothing.

## Choose how a story is captured

The `probara` parameters of a story, a component or the whole preview say how it is captured:

```ts
// src/Button.stories.ts
import { Button } from './Button';

export default { title: 'Button', component: Button, args: { label: 'Pay' } };

export const Primary = {};

export const Themes = {
  parameters: {
    probara: {
      modes: { light: { theme: 'light' }, dark: { theme: 'dark' } },
    },
  },
};
```

This sends `button--primary`, `button--themes [light]` and `button--themes [dark]`. Every parameter,
the names and what happens when a story is renamed: [Stories](docs/stories.md).

## Stories composed in your own tests

A test in the browser mode of Vitest that composes its stories itself, without the Storybook addon, captures them with
`probaraStorySnap`:

```tsx
// src/Button.test.tsx
import { probaraStorySnap } from '@probara/storybook/portable';
import { composeStories } from '@storybook/react-vite';
import { test } from 'vitest';
import * as stories from './Button.stories';

const { Primary } = composeStories(stories);

test('shows the button', async () => {
  await Primary.run();
  await probaraStorySnap(Primary, { title: stories.default.title });
});
```

The screenshots have the names, the modes, the `probara` parameters and the story that the plugin gives them, and belong to
your test. Add [`@probara/vitest-reporter`](https://github.com/cynch-me/probara-sdk/blob/main/packages/vitest-reporter/README.md)
to the reporters of the run: it uploads them. Four things to know:

- Give the component a `title`. Storybook makes the id of a story from it, and a composed story without one is
  `composedstory--primary`.
- A story with modes is rendered again in each one, and is no longer in the page afterwards: capture it last.
- Importing `@probara/storybook/portable` also turns on the `probaraSnap` calls of the play functions. The parameters
  of the preview count once `setProjectAnnotations` has them, as Storybook documents.
- `colorScheme` and `reducedMotion` need the plugin.

## Options of the plugin

<!-- plugin-options-table -->

| Option       | What it does                                                                                                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parameters` | The `probara` parameters every story starts from, under the ones of the preview. Hooks are not taken here: set them in the preview                                                                 |
| `tags`       | `{ include, exclude }`: capture only the stories with one of the first tags, and none with one of the second. The others still run as tests                                                        |
| `reporter`   | The options of [`@probara/vitest-reporter`](https://github.com/cynch-me/probara-sdk/blob/main/packages/vitest-reporter/docs/configuration.md), which uploads the screenshots at the end of the run |

`storybookTest({ tags: { include, exclude, skip } })` says which stories run at all, and a story that
does not run is not captured.

The plugin adds `@probara/vitest-reporter` to the run, unless your config lists it: then yours is
used, with its own options, and a sharded run needs its
[`snap` option](https://github.com/cynch-me/probara-sdk/blob/main/packages/vitest-reporter/docs/snap.md#sharded-runs).
The reporter also records the result of each test of the run in Probara, stories included.

## Pages

- [Stories](docs/stories.md): parameters, modes, viewports, play functions, hooks and names.
- [Only the changed stories](docs/changed-stories.md): `--changed` in a pull request, with its workflow.
- [Test runner](docs/test-runner.md): the same screenshots with `@storybook/test-runner`.
- [Coming from another tool](docs/coming-from-other-tools.md).

## License

Apache-2.0. The code adapted from other projects is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
