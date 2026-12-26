# Test runner

`@storybook/test-runner` visits every story of a Storybook that is built or running, in Playwright.
With the hooks of this package it captures each one, with the same [parameters](stories.md), names and
modes as the [Vitest plugin](../README.md).

Storybook ended its support of the test runner in favor of the Vitest addon, and its last version is
for Storybook 10. Prefer the Vitest plugin for a new setup. An older Storybook takes an older test runner:

| Storybook       | Test runner                   |
| --------------- | ----------------------------- |
| 10              | `@storybook/test-runner`      |
| 8.2 or later, 9 | `@storybook/test-runner@0.23` |
| 8.0 and 8.1     | `@storybook/test-runner@0.17` |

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

| Option                    | Variable                              | What it does                                                                                                                                                                         |
| ------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `snapBuildName`           | `PROBARA_SNAP_BUILD_NAME`             | The name of the build, when one commit has several                                                                                                                                   |
| `snapNonce`               | `PROBARA_SNAP_NONCE`                  | What the shards of one run share. Defaults to what the CI gives                                                                                                                      |
| `snapBaseBranch`          | `PROBARA_SNAP_BASE_BRANCH`            | The branch the build is compared with                                                                                                                                                |
| `snapPullRequest`         | `PROBARA_SNAP_PULL_REQUEST`           | The number of the pull request, or `false` for none                                                                                                                                  |
| `snapMode`                | `PROBARA_SNAP_MODE`                   | `monitoring` compares with the latest accepted monitoring build of the name, for a live Storybook. Defaults to `ci`                                                                  |
| `snapSubset`              | `PROBARA_SNAP_SUBSET`                 | Only a part of the stories ran: the others are skipped, not removed                                                                                                                  |
| `snapSkipped`             | `PROBARA_SNAP_SKIPPED`                | No story is captured, and the build passes at once                                                                                                                                   |
| `snapReferenceBranch`     | `PROBARA_SNAP_REFERENCE_BRANCH`       | The branch to compare with instead of the base branch                                                                                                                                |
| `snapReferenceCommit`     | `PROBARA_SNAP_REFERENCE_COMMIT`       | The commit to compare with, a full SHA                                                                                                                                               |
| `snapDiff`                | `PROBARA_SNAP_DIFF`                   | How the screenshots are compared: a preset such as `tolerant`, or detectors (JSON in the variable). The `diff` of a story wins                                                       |
| `snapAllowEmpty`          | `PROBARA_SNAP_ALLOW_EMPTY`            | A run that captured no story sends its build, in which every screenshot of the baseline is removed                                                                                   |
| `snapOutput`              | `PROBARA_SNAP_OUTPUT`                 | Save the screenshots in this folder instead of sending them, for [`probara snap upload`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/ci/cached-pipelines.md) |
| `snapFailOnUploadFailure` | `PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE` | The run fails when its screenshots cannot be sent                                                                                                                                    |

- For options of every story, use the `parameters` of [`probaraTestRunner`](#with-hooks-of-your-own) or of the preview.
- With `--shard`, the shards join one build, which is complete once each one ended.
- The build is a subset on its own when Jest picks the files by what changed or failed
  (`--onlyChanged`, `--changedSince`, `--onlyFailures`...). With `--includeTags`, `--excludeTags`, a file or
  a name, set `snapSubset` when the filter leaves out stories of the build.
- A story that fails sends its whole page as it was then, as the failure of its test, once for each visit that failed.
- A story that is retried sends each screenshot once, of the last visit that took it. The test runner passes a retry (`jest.retryTimes`)
  without rendering the story again, so the hooks render it: one that fails again is sent as a failure, and its result stays
  the one of the test runner.
- With `--watch`, nothing is captured.
- An upload that fails is logged, and does not change the exit code of the run unless `snapFailOnUploadFailure` is on: the
  stories keep their results, and the run exits 1. It fails on a missing token or project and on a wrong Snap option too, never
  when no story was captured, unless `snap` is `true`.
- It sends screenshots alone, not the results of the stories.

## What differs from the Vitest plugin

- The page is 1280 × 720 unless the story or the mode sets a viewport. The Vitest addon makes it
  1200 × 900. The viewport is part of the identity of a screenshot, so changing from one to the other
  starts new baselines.
- A global that a story sets itself (its `globals`) wins over the one of a mode, as in Storybook.
  `viewport` is the exception: the one of the mode wins.
