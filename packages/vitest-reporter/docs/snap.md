# Probara Snap

Probara Snap compares screenshots of your pages between commits. A test that runs in
[browser mode](browser-mode.md) takes them with `probaraSnap`, and the reporter uploads them at the
end of the run as one build of the commit. Probara compares each one with its baseline and shows the
changes for review. A change never fails the test or the run.

## Take a screenshot

<!-- project: snap -->

```ts
// tests/checkout.test.ts
import { probaraSnap } from '@probara/vitest-reporter';
import { test } from 'vitest';

test('checkout', async () => {
  // Render the page or the component first, as in any browser test.
  await probaraSnap('checkout');
  await probaraSnap('checkout-whole', { fullPage: true, mask: ['.order-number'] });
});
```

`probaraSnap` returns a promise: await it. The screenshot is taken by the browser provider of the
project (`page.screenshot` of Vitest's browser context), so it needs nothing installed beside
browser mode itself. The last log line of the run is the page of the build:
`[probara] Sent 2 screenshots to the Snap build #1 (2 new files): https://app.probara.net/projects/SHOP/snap/01JD2K7M9Q4V6X8Z0B3C5E7G9H`.

A file Probara already holds is not uploaded again, so a run whose pages did not change uploads
nothing new.

In watch mode (`vitest --watch`) the screenshots are taken and none is sent: a build belongs to a
commit of one whole run.

In a test that runs in Node, `probaraSnap` takes nothing, and one warning says so:

<!-- output: snap -->

```text
$ npx vitest run
[probara] probaraSnap() takes screenshots in browser mode only: nothing is captured in this test
[probara] Sending 1 result of 1 test (1 passed, 0 failed, 0 skipped, 0 blocked)
[probara] Recorded 1 result (1 new case, 0 unmatched) in R-1 (closed): https://app.probara.net/projects/SHOP/runs/R-1
```

## Names

A screenshot is identified by its test, its name, the browser, the viewport and the color scheme:
the same name in Chromium and in Firefox, or in the light and the dark scheme, is two screenshots.

- Without a name, a screenshot takes the titles of its test and a count: `await probaraSnap()` in the test
  `renders` of `cart` is `cart > renders 1`.
- A name must be unique within a test. Using one twice fails the test with
  `probaraSnap(): the name "checkout" is already used in this test`.
- Two tests may take the same name: each keeps its own screenshot.
- The project of the config, when it has a name, is part of the identity too: the same name in two projects, such as one for
  each language, is two screenshots. It is sent also when the config has only one, so adding a second keeps the history of the
  first.
- A retried or repeated test takes its screenshots again. Of each one, the last attempt that took it is sent, with the number of that
  attempt: one that only an earlier attempt reached is kept.

Each screenshot is linked to its test, and to the cases the test links
([linking](linking.md)).

Each screenshot also carries what Probara shows beside it: the reporter and its version, Vitest and
its version, the URL of the test's page (`location.href` in the browser), the retry and the
`retries` of the test (its `retry` option, or the one of the config), its annotations with the file and line that make them, its tags
(Vitest 4.1 and later), and where it is declared when Vitest collects locations
(`includeTaskLocation`). With the Playwright provider it also carries the version of the browser.

## What `probaraSnap` does before the capture

It holds the page still and waits until it settled: each step below is on. Then it takes the
screenshot and gives the page back as it was. When the page does not settle in 10 seconds
(`timeout`), the call fails and lists what is pending, such as `some images are still loading`.

`stabilize: { waitForAriaBusy: false }` turns one step off, and `stabilize: false` all of them:

<!-- snap-steps-table -->

| Step                      | What it does                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `waitForFonts`            | Waits for the fonts of the page                                                                                                                                                                   |
| `waitForImages`           | Loads every image at once, lazy ones included, and waits for them. An image that fails to load is not waited for                                                                                  |
| `loadLargestSrcset`       | With `viewports`, loads the largest image of each `srcset`: a browser keeps the largest one it loaded                                                                                             |
| `waitForAriaBusy`         | Waits until no visible element has `aria-busy="true"`                                                                                                                                             |
| `waitForBackgroundImages` | Waits for the CSS background images inside the elements marked with `data-probara-snap-background`. `true` waits for those of the whole page, `{ selector }` for those of the elements it matches |
| `pauseGifs`               | Shows the first frame of each GIF: an image whose address ends in `.gif`, or marked with `data-probara-snap-gif`                                                                                  |
| `pauseSvgAnimations`      | Holds the SVG animations that repeat forever at their start                                                                                                                                       |
| `hideCarets`              | Hides the text caret                                                                                                                                                                              |
| `hideScrollbars`          | Hides the scrollbars                                                                                                                                                                              |
| `disableSpellcheck`       | Turns off the spelling marks of the fields                                                                                                                                                        |
| `fontAntialiasing`        | Smooths fonts the same way on every system                                                                                                                                                        |
| `roundImageSize`          | Rounds the size of images to whole pixels                                                                                                                                                         |
| `stabilizeSticky`         | With `fullPage`, holds fixed and sticky elements where they are, when that moves nothing                                                                                                          |

CSS animations and transitions are stopped too, unless `animations` is `allow`. When the mouse is over
an element, it is moved off the page, unless `disableHover` is `false` (Playwright provider).

An element, a `clip` or a `fullPage` that does not fit in the frame of the test is captured at its real size: the
frame grows for the capture, and shrinks back.

Set `test.browser.viewport` in the Vitest config, so every run takes its screenshots at the same size.

## Options

<!-- snap-options-table -->

| Option         | Type                                      | Default                | What it does                                                                                                             |
| -------------- | ----------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `element`      | selector, element or locator              | the page               | Capture this element only                                                                                                |
| `padding`      | `number \| number[]`                      | none                   | Pixels of the page around the element, on all sides or as in CSS: `[vertical, horizontal]`, `[top, right, bottom, left]` |
| `clip`         | `{ x, y, width, height }`                 | none                   | Capture this part of the page                                                                                            |
| `fullPage`     | `boolean`                                 | `false`                | Take the whole document of the test instead of the viewport                                                              |
| `viewports`    | list, see [viewports](#viewports)         | the size of the page   | Take a screenshot at each of these sizes                                                                                 |
| `mask`         | `string[]`                                | none                   | Paint a box over the elements of these CSS selectors                                                                     |
| `maskColor`    | `string`                                  | `#FF00FF`              | The color of the boxes                                                                                                   |
| `hide`         | `string[]`                                | none                   | Make the elements of these CSS selectors invisible, keeping their space                                                  |
| `remove`       | `string[]`                                | none                   | Take the elements of these CSS selectors out of the layout                                                               |
| `css`          | `string`                                  | none                   | CSS of the capture alone                                                                                                 |
| `animations`   | `'disabled' \| 'allow'`                   | `disabled`             | `allow` leaves CSS animations and transitions running                                                                    |
| `disableHover` | `boolean`                                 | `true`                 | Move the mouse off the page when it is over an element                                                                   |
| `stabilize`    | `boolean` or an object of steps           | `true`                 | The [steps](#what-probarasnap-does-before-the-capture) that hold the page still                                          |
| `timeout`      | `number`                                  | `10000`                | How long the page has to settle, and then the element to show, in milliseconds                                           |
| `before`       | `({ stabilize }) => unknown`              | none                   | Called before each capture, once the viewport is set. `await stabilize()` waits for the page to settle                   |
| `after`        | `() => unknown`                           | none                   | Called after each capture, with the page as it was                                                                       |
| `ariaSnapshot` | `boolean`                                 | `false`                | Capture the [ARIA snapshot](#aria-snapshots) too                                                                         |
| `type`         | `'png' \| 'jpeg'`                         | `png`                  | The format of the image. `jpeg` is smaller, and its artifacts can count as changes                                       |
| `quality`      | `number`                                  | the browser's          | The quality of a `jpeg`, from 0 to 100                                                                                   |
| `diff`         | `'tolerant'`, another preset or detectors | the project's          | How different the images must be to count as a change: see [comparison](#how-screenshots-are-compared)                   |
| `tag`          | `string \| string[]`                      | none                   | Tags of the screenshot                                                                                                   |
| `description`  | `string`                                  | none                   | What the screenshot shows, for its reviewer                                                                              |
| `locale`       | `string`                                  | the `lang` of `<html>` | The language of the page, such as `es-CO`                                                                                |
| `baseName`     | `string \| string[]`                      | its own name           | The names of the screenshots to compare with, the first that has a baseline                                              |

An `element` counts as seen when it has a size and is not hidden. One without a box of its own, such as a wrapper of absolute children, one with
`display: contents` or a line of an SVG, is captured as far as its content shows. The call waits for it up to `timeout`, then fails the test with
`the element "..." is hidden or has no size`, or `no element matches "..."`: an image of it would show nothing.

### For every screenshot of the run

`snapDefaults` (`PROBARA_SNAP_DEFAULTS`, as JSON) gives options to every capture, and an option of a capture
wins over its default:

```ts
reporters: [
  'default',
  [
    '@probara/vitest-reporter',
    { snapDefaults: { hide: ['.chat-widget'], css: '.clock { visibility: hidden }' } },
  ],
],
```

It takes `ariaSnapshot`, `fullPage`, `disableHover`, `type`, `quality`, `mask`, `maskColor`, `hide`, `remove`, `css`, `animations`, `viewports`, `stabilize` and `timeout`. The elements are CSS selectors. A story takes its own from the
`probara` parameters of [Storybook](https://github.com/cynch-me/probara-sdk/blob/main/packages/storybook/docs/stories.md).

To treat an element the same in every test, mark it in the page:

| Attribute                         | In every capture, the element                                                   |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `data-probara-snap="blackout"`    | is painted over with a box, as `data-probara-snap-mask` does                    |
| `data-probara-snap="transparent"` | is transparent, and keeps its space                                             |
| `data-probara-snap-hide`          | is invisible, and keeps its space                                               |
| `data-probara-snap="removed"`     | is taken out of the layout                                                      |
| `data-probara-snap-no-radius`     | has square corners                                                              |
| `data-probara-snap-background`    | is waited for until its CSS background images, and those inside it, have loaded |
| `data-probara-snap-gif`           | is an animated GIF to hold still, whatever its address                          |

While a capture is taken, `<html>` has the class `probara-snap`, so your own CSS can tell.

## Viewports

`viewports` is a list of sizes (`{ width: 1280, height: 720 }`), devices by name (`'iphone-16'`), and
devices turned (`{ preset: 'ipad-11', orientation: 'landscape' }`).

`portrait` is always taller than wide and `landscape` wider than tall; without an `orientation`, a device
has the shape it is held in. Your editor completes the names of the devices.

The screenshots keep the name of the call: the viewport is part of what identifies a screenshot, so
adding a size to the list leaves the history of the others alone. The page gets its size back afterwards.

## ARIA snapshots

An ARIA snapshot is the accessibility tree of the page as text. Take it beside a screenshot with
`ariaSnapshot: true`, or alone with `await probaraAriaSnapshot('cart')`. It needs browser mode with the
Playwright provider, and Playwright 1.49. Taken with a screenshot, both show together in the review. An empty
one is left out with a warning.

## Text snapshots

`probaraTextSnapshot` captures any value as text, in Node and in browser mode:

<!-- project: text -->

```ts
// tests/order.test.ts
import { probaraTextSnapshot } from '@probara/vitest-reporter';
import { test } from 'vitest';

test('order', async () => {
  await probaraTextSnapshot({ total: 30 }, { name: 'order' });
  await probaraTextSnapshot('<h1>Order</h1>', { name: 'mail', extension: 'html' });
});
```

Probara compares them line by line, each under its name and in its format:

<!-- output: text, scenario: snap -->

```text
$ npx vitest run
[probara] Sending 1 result of 1 test (1 passed, 0 failed, 0 skipped, 0 blocked)
[probara] Recorded 1 result (1 new case, 0 unmatched) in R-1 (closed): https://app.probara.net/projects/SHOP/runs/R-1
[probara] Sent 2 screenshots to the Snap build #1 (2 new files): https://app.probara.net/projects/SHOP/snap/01JD2K7M9Q4V6X8Z0B3C5E7G9H
```

A string is kept as it is. Any other value, a DOM element too, is printed as Vitest prints it in its own
snapshots, or by your `serialize`. The other options are `tag`, `description` and `baseName`.

## How screenshots are compared

`diff` says how different two images must be to count as a change. Without it, the one of
`snapDiff` (`PROBARA_SNAP_DIFF`) is used for the whole run, else the one of the Snap settings of the project.

- A preset, from the one that sees the most to the one that sees the least: `strict`, `sensitive`, `standard`,
  `tolerant`, `relaxed`.
- Detectors of your own: `{ detectors: [{ colorThreshold: 0.2, minDiffArea: '4px' }], antialiasing: 'subpixel' }`.
  A detector finds a change where at least `minDiffArea` of the image, in pixels (`4px`) or as a share (`0.5%`),
  differs by more than `colorThreshold`, from 0 to 1. `antialiasing` says what to leave out: `classic`, the default,
  the smoothed edges; `subpixel` also text drawn less than a pixel away; `off` nothing.

It took the place of `threshold`: a call that still has it fails, and says so.

What is too long is cut with a warning: a name at 255 characters, a `description` at 2,000 characters, a tag at 128, and the tags after
the 50th are left out.

`type` and `quality` need the Playwright provider.

## Credentials in CI

`PROBARA_API_TOKEN` sends the results and the screenshots: an app token, or an upload key that reaches one project
only. In GitHub Actions the screenshots need no token: give the job `id-token: write`, and turn on GitHub Actions
sign-in in the Snap settings of the project. The pull request of a fork, which gets no secret, is let in by its
own setting:

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    env:
      PROBARA_SNAP: 'true'
```

The results still need the token, or in the pull request of a fork its
[`GITHUB_TOKEN`](ci/github-actions.md#fork-pull-requests). A job without either sends only its screenshots when the `snap` option is on
(`PROBARA_SNAP=true`), and says so. [Probara Snap in CI](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/ci/snap.md#credentials) has
the setup of each one and what a refusal means.

## The commit and the branch

A build belongs to a commit and a branch, read from the CI ([run source](runs.md#run-source)), and
to the pull or merge request the CI names. Probara Snap reads more than a run does:

- The commit of a pull request is its head, which is where the status of the build goes. The merge
  commit a CI builds is sent beside it, as the commit the screenshots are of. On GitHub Actions this holds for `pull_request`,
  `pull_request_target`, `workflow_run` and `check_run`. A merge queue run (`merge_group`) keeps its
  own commit and queue branch, with the branch it merges into as the base branch and the number of
  its pull request. GitHub names only the last one of a group: give all of them, its own too, with
  `PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS=41,42`.
- On a GitHub `push`, the open pull request of the commit is looked up when the job has
  `GITHUB_TOKEN` in its environment (with `pull-requests: read`), except on the default branch.
- The title and the author of the commit, the CI and its run, and how the tests of the job ended are
  sent with the build. The email of the author is not.
- Travis CI, Bitrise and Heroku CI are read too. Outside a CI, the commit and the branch are the ones
  git has checked out.

Each value has an override. The option wins over its variable, and the variable over the CI:

| Value            | Option                | Variable                        |
| ---------------- | --------------------- | ------------------------------- |
| Commit           | `source.commit`       | `PROBARA_COMMIT`                |
| Branch           | `source.branch`       | `PROBARA_BRANCH`                |
| Pull request     | `snapPullRequest`     | `PROBARA_SNAP_PULL_REQUEST`     |
| Base branch      | `snapBaseBranch`      | `PROBARA_SNAP_BASE_BRANCH`      |
| Build name       | `snapBuildName`       | `PROBARA_SNAP_BUILD_NAME`       |
| Nonce            | `snapNonce`           | `PROBARA_SNAP_NONCE`            |
| Mode             | `snapMode`            | `PROBARA_SNAP_MODE`             |
| Subset           | `snapSubset`          | `PROBARA_SNAP_SUBSET`           |
| Skipped          | `snapSkipped`         | `PROBARA_SNAP_SKIPPED`          |
| Reference branch | `snapReferenceBranch` | `PROBARA_SNAP_REFERENCE_BRANCH` |
| Reference commit | `snapReferenceCommit` | `PROBARA_SNAP_REFERENCE_COMMIT` |
| Comparison       | `snapDiff`            | `PROBARA_SNAP_DIFF`             |

The commit must be a full SHA, of 40 characters or of 64 in a SHA-256 repository. `false` as the pull request is none, so
`PROBARA_SNAP_PULL_REQUEST` takes the variable of a CI that says `false` outside of one.

One run sends one build, named `default`. To send several builds for one commit (a desktop and a
mobile suite, say), give each `vitest run` its own `snapBuildName` (`PROBARA_SNAP_BUILD_NAME`).

## The baseline

Probara compares a build with a baseline build of an earlier commit, which it picks from the git
history. The reporter sends the merge base of the commit and its base branch, then as many of its
ancestors as Probara takes. The base branch is `snapBaseBranch` (`PROBARA_SNAP_BASE_BRANCH`), else the one the pull
request targets, else the one of the Snap settings of the project, else the default branch of the
repository. So a branch without a pull request is
compared with the default branch, never with its own earlier builds; on the default branch the list
starts at the commit itself. In a job that checked out the test merge of a pull request, it starts at
the commit of the base branch that was merged.

The history is read from the checkout, and more of it is fetched from `origin` when the clone is
shallow, so the CI checkout needs no `fetch-depth: 0`. It is fetched in steps up to 5,000 commits, for about a
minute: with a baseline older than what that reaches, check the whole history out. When git is missing or the history cannot be
read, the build is still sent, and one warning says why: Probara then only takes an approved build of
the same commit and branch as its baseline. When the checkout has no history, Probara reads the commits from GitHub or
GitLab, if the project is connected to it. In a pull request of a fork it always reads them itself.

`snapReferenceBranch` compares the build with the newest baseline of another branch, and
`snapReferenceCommit` with the build of a commit.

On GitHub, Probara posts the outcome of the comparison as a status on the commit. To gate another
CI on it, run
[`probara snap wait --fail-on-changes`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#probara-snap-wait)
in a job after the tests.

## A part of the tests

A build that holds only some of the screenshots looks like one that removed the others. As a subset,
the others are skipped instead, and the build is never a baseline.

- The reporter marks the build itself when the run picks its tests by what changed or failed:
  `vitest --changed` and `vitest related`, and `runCasesOnly`.
- It does not when you filter them by name or file (`-t`, `vitest run checkout`). A
  command that always filters is your whole visual suite, and as a subset it would never have a baseline.
  Say it yourself when the filter leaves screenshots out:

```bash
PROBARA_SNAP_SUBSET=true npx vitest run -t checkout
```

`snapSubset: false` says that the run is whole, whatever its command.

## Skip the visual tests

When the status of Probara Snap is a required check, a run that takes no screenshots still has to send
a build. With `snapSkipped` it sends one that passes at once:

```bash
PROBARA_SNAP_SKIPPED=true npx vitest run
```

A job that runs no test at all does it with
[`probara snap skip`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#probara-snap-skip).

## A run without screenshots

A whole run that takes no screenshot sends no build, even with `snap: true`. These do send one:

- **A [part of the tests](#a-part-of-the-tests) with `snap: true`**: a build without screenshots, in which nothing is
  removed.
- **One of several jobs with `snap: true`**, which only says that it is done.
- **A run with `snapSkipped`**, which [passes at once](#skip-the-visual-tests).
- **A run with `snapAllowEmpty: true`** (`PROBARA_SNAP_ALLOW_EMPTY=true`) and `snap: true`, for when a whole run without
  screenshots has to be seen, as after somebody deleted the last visual test. The build says that every screenshot of
  its baseline was removed: on a pull request it waits for a review, and on the default branch it is the next baseline.

A required check waits for good when no build is sent. Keep `snap: true` in the runs of a part of the tests, such as
`vitest --changed`, and [skip](#skip-the-visual-tests) the runs that never take a screenshot. The reporter warns when a
part of the tests sent no build, once any Snap option is set: without one, nothing says that the project has visual tests.

## Send the screenshots later

With `snapOutput: '.probara-snap'` (`PROBARA_SNAP_OUTPUT`) the run sends no build: it saves the screenshots in that
folder, with everything the reporter knows of them. It needs no token for that. Send them with
`npx @probara/cli snap upload .probara-snap`, from another job or from a pipeline that restores the folder from its
cache: [Turborepo and Nx](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/ci/cached-pipelines.md).
The reference and base branches you set are saved too; the pull request and the nonce are of the job that sends.

## Watch a live site

With `snapMode: 'monitoring'` the build is compared with the latest accepted monitoring build of its
name, not with the history of git. Run it on a schedule, with a `snapBuildName` of its own:

```bash
PROBARA_SNAP_MODE=monitoring PROBARA_SNAP_BUILD_NAME=production npx vitest run
```

[Probara Snap in CI](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/ci/snap.md) has
whole jobs: parallel ones, a part of the tests, a merge queue and a schedule.

## Sharded runs

How the shards of a pipeline reach Probara Snap depends on how they report
([sharding](ci/sharding.md)):

- **Blob reports merged by one job** (pattern 1). The shards send nothing, and
  `vitest --merge-reports` uploads the screenshots of every shard as one build. Carry the
  attachments folder of every shard to the merging job, as for any attached file
  ([carry the blobs and the attachments](ci/sharding.md#carry-the-blobs-and-the-attachments)).
  Nothing else is needed.
- **Each shard reports** (pattern 2, or the jobs of one GitHub Actions run). Each
  `vitest run --shard` uploads its own screenshots, and the shards of one CI run join one build,
  which is complete once every shard sent its part. They find each other by a nonce the reporter
  reads from the CI: the run id and attempt on GitHub Actions, the pipeline id on GitLab CI,
  CircleCI (the workflow id), Azure Pipelines, Jenkins, Bitbucket Pipelines and Buildkite. On
  another CI, set `PROBARA_SNAP_NONCE` to the same value in every shard, and to a new one in every
  run.

When each shard reports, turn the `snap` option on in every shard (`snap: true`, or
`PROBARA_SNAP=true`):

```ts
reporters: ['default', ['@probara/vitest-reporter', { snap: true }]],
```

With it, a shard that takes no screenshot still tells Probara it is done, so the build does not wait
for it. Without it, a shard sends only the screenshots it took and the reporter warns that the build
may never complete; a shard that takes none sends nothing to Probara Snap. A run without
`--shard` does not need the option.

A `--shard` run carries its total, so the build completes with its last shard:
[`probara snap finalize`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#probara-snap-finalize)
is not needed.

## Jobs that share a nonce

A run without `--shard` and without a nonce is a build of its own, complete at once: the nonce the CI gives
is only read in a sharded run. When you set `PROBARA_SNAP_NONCE` (`snapNonce`) in jobs that are not
shards, they join one build, and nothing says how many they are. The build then waits for a last job
that runs
[`probara snap finalize`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#probara-snap-finalize)
with the same nonce, and expires without it. Turn `snap` on in every one of them, so a job without
screenshots joins too.

## Failure screenshots

The screenshots Vitest takes when a browser test fails and the files a test attaches stay
[attachments](attachments.md#failure-screenshots) of the result. Only `probaraSnap` sends
screenshots to Probara Snap, and they are not attached to the result.

## When the upload fails

Like every reporting problem, a failed upload is logged and never changes Vitest's exit code. Each
plan includes a number of Snap screenshots per month; once it is used up, Probara refuses the
screenshots of the job and one line says so, starting with
`[probara] Could not send the Snap screenshots:`. The test results are recorded all the same.

To fail the run when its screenshots were not sent, set `snapFailOnUploadFailure: true`
(`PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE=true`). Every test keeps its own result, `npx vitest run` exits 1, and
the log says why, starting with `The run fails because its Snap screenshots were not sent`. `PROBARA_ENABLED=false` never
fails a run.

It fails on whatever keeps the screenshots of the run from Probara: no token or project, a Snap option with a wrong value, a refused upload. A run
that took no screenshot and does not set `snap: true`, one with `snap: false`, and a wrong option of another feature never fail for it.
