# Only the changed stories

[Back to the README](../README.md)

With many stories, a pull request can run only the ones its changes reach. With the Vitest plugin each file of stories is
a test file, so `--changed` of Vitest picks them:

```sh
npx vitest run --project=storybook --changed origin/main
```

The build is a subset on its own: the stories that did not run are not removed, and it is never a baseline. When the
changes reach no story, it is sent without screenshots, so a required check does not wait for it.

## What counts as reached

Vitest follows imports: a story runs when its file imports a changed one, directly or through others. A change of
`.storybook/preview.ts`, or of a style sheet it loads, reaches no story that way. Name those files in
`forceRerunTriggers`, at the root of the config, and a change of one runs every story:

```ts
// vitest.config.ts
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { probaraStorybook } from '@probara/storybook/vitest';
import { playwright } from '@vitest/browser-playwright';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      '**/.storybook/**/*.{ts,tsx,js,jsx,css,html}',
      '**/src/styles/**',
    ],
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

The extensions leave out `.storybook/storybook.lock`, which Storybook writes while it runs: with it, every run would be a
whole one. Put your global styles, fonts and theme files in place of `src/styles`. The defaults already hold `package.json` and the
configs of Vite and Vitest. A file a story reads without importing it, such as an image of `public/`, has to be named too.

## The workflow

The pull request runs what it changed, and the default branch every story, since only a whole build is a baseline:

```yaml
name: Stories
on:
  push:
    branches: [main]
  pull_request:

jobs:
  stories:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    env:
      PROBARA_SNAP: 'true'
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v5
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - if: github.event_name == 'pull_request'
        run: npx vitest run --project=storybook --changed "origin/$GITHUB_BASE_REF"
      - if: github.event_name != 'pull_request'
        run: npx vitest run --project=storybook
```

- `fetch-depth: 0` brings the history of the base branch, which `--changed` compares with. Without it the step fails or
  picks the wrong stories.
- Name the branch: `--changed` alone looks only at what is not committed, which is nothing in CI.
- `id-token: write` signs the job in without a token. See
  [credentials in CI](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/ci/snap.md#credentials).
