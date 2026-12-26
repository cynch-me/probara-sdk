---
name: probara-snap-setup
description: 'Trigger: add visual tests, visual regression, screenshot tests, Probara Snap setup. Capture stable screenshots with Playwright, Vitest, Cypress, Storybook or a folder of images, and send them from CI.'
license: Apache-2.0
metadata:
  author: cynch-me
  version: '1.0'
---

# Set up Probara Snap

Probara Snap compares the screenshots of a commit with those of an earlier one. A run sends one **build**; people or
agents review what changed. A change never fails the tests.

## Rules

- Extend the test tool the project has. Do not add a second one to take screenshots.
- Read the config, two existing tests and the CI workflow before you write.
- Ask the person for the project code (`PROBARA_PROJECT`, such as `SHOP`). Never invent it.
- Never ask for a token in the chat, print one, or write one in a file. The person stores it as the CI secret
  `PROBARA_API_TOKEN`. No option or flag takes it.
- Start with three to five screens that matter. Add more once two builds in a row are clean.

## 1. Pick the package

| The project has        | Install                        | Take a screenshot                                            | Guide                                                                                                      |
| ---------------------- | ------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Playwright             | `@probara/playwright-reporter` | `await probaraSnap(page, 'checkout')`                        | [Playwright](https://github.com/cynch-me/probara-sdk/blob/main/packages/playwright-reporter/docs/snap.md)  |
| Vitest, browser mode   | `@probara/vitest-reporter`     | `await probaraSnap('checkout')`; in Node it captures nothing | [Vitest](https://github.com/cynch-me/probara-sdk/blob/main/packages/vitest-reporter/docs/snap.md)          |
| Cypress                | `@probara/cypress-reporter`    | `cy.probaraSnap('checkout')`                                 | [Cypress](https://github.com/cynch-me/probara-sdk/blob/main/packages/cypress-reporter/docs/snap.md)        |
| Storybook              | `@probara/storybook`           | Nothing to write: `probaraStorybook` captures every story    | [Storybook](https://github.com/cynch-me/probara-sdk/blob/main/packages/storybook/README.md)                |
| Images of another tool | `@probara/cli`                 | `probara snap upload screenshots`                            | [CLI](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#probara-snap-upload) |

- Register the reporter in the config of the tool: it uploads at the end of the run.
- Cypress needs three registrations: the reporter, the plugin (`probaraNodeEvents` of
  `@probara/cypress-reporter/setup`) and `@probara/cypress-reporter/support` in the support file.
- Two suites of one commit (pages and stories) are two builds: give each its own `snapBuildName`.
- A name is unique within its test and does not change: a renamed screenshot loses its baseline. To rename one, set
  `baseName` to the former name.

```ts
// tests/checkout.spec.ts
import { test } from '@playwright/test';
import { probaraSnap } from '@probara/playwright-reporter';

test('checkout', async ({ page }) => {
  await page.goto('/checkout');
  await page.getByRole('heading', { name: 'Your order' }).waitFor();
  await probaraSnap(page, 'checkout', { fullPage: true, mask: ['.order-number'] });
});
```

## 2. Make the captures stable

The capture already waits for fonts, images and `aria-busy`, and stops animations. Leave `stabilize` on. You still have to:

1. Wait for the content of the page before the call. Never use a fixed delay.
2. Fix the data: seed it, mock the API, freeze the clock, seed random values.
3. Fix the size: the viewport of the config, or `viewports`.
4. Cover what cannot be fixed: `mask` paints it over, `hide` keeps its space, `remove` takes it out. To do it in every
   test, mark the element with `data-probara-snap="blackout"`, `data-probara-snap-hide` or `data-probara-snap="removed"`.
5. In Playwright, launch Chromium with `--disable-lcd-text` and `--font-render-hinting=none`.
6. Take the baseline and the screenshots in the same CI image. Never compare a laptop with CI.

Do not raise `diff` to hide noise: fix the capture first.

## 3. Give CI a credential

Pick one. The [credentials page](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/ci/snap.md#credentials) says what each refusal means.

| Case                             | What to do                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| Any CI                           | An upload key (one project) or an app token (the organization), in `PROBARA_API_TOKEN`              |
| GitHub Actions, without a secret | `id-token: write` in the job, and GitHub Actions sign-in (`githubOidcEnabled`) in the Snap settings |
| Pull requests of forks           | Uploads from forks (`tokenlessEnabled`) in the Snap settings. Never `pull_request_target`           |

The last two need the GitHub integration, with the repository as the **Default** one of the project. A person turns the
settings on; do it yourself (`update_snap_settings`) only when asked. Both send screenshots, not test results.

```yaml
# GitHub Actions, Playwright, no secret
on:
  push:
    branches: [main]
  pull_request:

jobs:
  visual:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    env:
      PROBARA_SNAP: 'true'
    steps:
      - uses: actions/checkout@v5
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npx playwright test
```

Run it on pushes to the default branch too: those builds are the baselines.

## 4. Split or partial runs

| The run                                   | What to do                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Playwright or Vitest with `--shard`       | `snap: true` (`PROBARA_SNAP`) in every shard. The last one completes the build                    |
| Cypress on several machines               | `snap: true` on every machine, then one last job, even when tests failed: `probara snap finalize` |
| Folders of images, known total            | `probara snap upload screenshots --shard 2/3`                                                     |
| Folders of images, unknown total          | `probara snap upload screenshots --parallel`, then `probara snap finalize`                        |
| A CI that is not detected                 | The same `PROBARA_SNAP_NONCE` in every job, a new one for each run                                |
| Only some of the tests                    | `PROBARA_SNAP_SUBSET=true`. Without it, what did not run counts as removed                        |
| No visual test, but the check is required | `probara snap skip`                                                                               |

`--last-failed` and `--only-changed` of Playwright mark the subset on their own. Whole jobs:
[Probara Snap in CI](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/ci/snap.md#parallel-jobs).

To stop another CI on a change, run this after the tests. It exits 4 until the changes are accepted:

```bash
npx @probara/cli snap wait --fail-on-changes
```

## 5. Check the first two builds

The last log line of the run is the URL of the build. No line: the run took no screenshot or had no credential
(`PROBARA_DEBUG=true` says which one was used).

1. **First build.** Everything is `added`. On a pull request it is an `orphan` build and waits for a review; on the default
   branch it is a `reference` build and becomes the baseline. Open every image: no spinner, no missing font, no real
   customer data, the right size.
2. **Second build, without a visual change.** Expect a `check` or `reference` build with `no-changes`. Any change here is an
   unstable capture: fix it now, with the `probara-snap-flaky` skill.

Then change a color in a branch and check that the build says `changes-detected`.

## Report

Say which screens are captured, which credential CI uses, what the person still has to do (secret, settings, integration),
and the URLs of the two builds. If you could not run CI, say that nothing was verified there.
