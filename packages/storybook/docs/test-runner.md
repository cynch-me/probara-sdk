# Test runner

`@storybook/test-runner` visits every story of a Storybook that is built or running, in Playwright.
With the hooks of this package it captures each one, with the same [parameters](stories.md), names and
modes as the [Vitest plugin](../README.md).

Storybook ended its support of the test runner in favor of the Vitest addon, and its last version is
for Storybook 10. Prefer the Vitest plugin for a new setup. With Storybook 8.6 or 9 the test runner is the
one of 0.23: `npm install --save-dev @storybook/test-runner@0.23`.

## Set it up

```sh
npm install --save-dev @probara/storybook @storybook/test-runner
```

Add the hooks, which capture the stories:

```ts
// .storybook/test-runner.ts
import { probaraTestRunner } from '@probara/storybook/test-runner';

export default probaraTestRunner();
```

And the reporter, which uploads the screenshots when the run ends. Reporters belong to the Jest config of
the test runner, a file at the root of the project (`npx test-storybook --eject` writes one):

```js
// test-runner-jest.config.js
import { getJestConfig } from '@storybook/test-runner';

export default {
  ...getJestConfig(),
  reporters: ['default', '@probara/storybook/test-runner-reporter'],
};
```

Without the reporter nothing is captured, and a warning says so. Then build Storybook, serve it, and run the
test runner on it, with `PROBARA_API_TOKEN` and `PROBARA_PROJECT` set:

```sh
npx test-storybook --url http://127.0.0.1:6006
```

## With hooks of your own

```ts
import type { TestRunnerConfig } from '@storybook/test-runner';
import { probaraTestRunner } from '@probara/storybook/test-runner';

const probara = probaraTestRunner({ tags: { exclude: ['no-snap'] } });

const config: TestRunnerConfig = {
  async preVisit(page, context) {
    await probara.preVisit(page, context);
  },
  async postVisit(page, context) {
    await probara.postVisit(page, context);
  },
};

export default config;
```

`probaraTestRunner` takes the `parameters` and the `tags` of the
[plugin](../README.md#options-of-the-plugin).

## The reporter

It takes the options of
[`@probara/core`](https://github.com/cynch-me/probara-sdk/blob/main/packages/core/README.md) and
the ones of the build, each with its variable:
`['@probara/storybook/test-runner-reporter', { snapBuildName: 'storybook' }]`.

<!-- reporter-options-table -->

| Option                | Variable                        | What it does                                                                                                        |
| --------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `snapBuildName`       | `PROBARA_SNAP_BUILD_NAME`       | The name of the build, when one commit has several                                                                  |
| `snapNonce`           | `PROBARA_SNAP_NONCE`            | What the shards of one run share. Defaults to what the CI gives                                                     |
| `snapBaseBranch`      | `PROBARA_SNAP_BASE_BRANCH`      | The branch the build is compared with                                                                               |
| `snapPullRequest`     | `PROBARA_SNAP_PULL_REQUEST`     | The number of the pull request, or `false` for none                                                                 |
| `snapMode`            | `PROBARA_SNAP_MODE`             | `monitoring` compares with the latest accepted monitoring build of the name, for a live Storybook. Defaults to `ci` |
| `snapSubset`          | `PROBARA_SNAP_SUBSET`           | Only a part of the stories ran: the others are skipped, not removed                                                 |
| `snapSkipped`         | `PROBARA_SNAP_SKIPPED`          | No story is captured, and the build passes at once                                                                  |
| `snapReferenceBranch` | `PROBARA_SNAP_REFERENCE_BRANCH` | The branch to compare with instead of the base branch                                                               |
| `snapReferenceCommit` | `PROBARA_SNAP_REFERENCE_COMMIT` | The commit to compare with, a full SHA                                                                              |

- With `--shard`, the shards join one build, which is complete once each one ended.
- The build is a subset on its own when Jest picks the files by what changed or failed
  (`--onlyChanged`, `--changedSince`, `--onlyFailures`...). With `--includeTags`, `--excludeTags`, a file or
  a name, set `snapSubset` when the filter leaves out stories of the build.
- A story that is retried is sent once, as its last visit captured it.
- With `--watch`, nothing is captured.
- An upload that fails is logged, and never changes the exit code of the run.
- It sends screenshots alone, not the results of the stories.

## What differs from the Vitest plugin

- The page is 1280 × 720 unless the story or the mode sets a viewport. The Vitest addon makes it
  1200 × 900. The viewport is part of the identity of a screenshot, so changing from one to the other
  starts new baselines.
- A global that a story sets itself (its `globals`) wins over the one of a mode, as in Storybook.
  `viewport` is the exception: the one of the mode wins.
