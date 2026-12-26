# Probara Snap

Probara Snap compares screenshots of your pages between commits. A test takes them with
`cy.probaraSnap`, and the plugin uploads them at the end of `cypress run` as one build of the
commit. Probara compares each one with its baseline and shows the changes for review. A change
never fails the test or the run.

It needs the three registrations of the [quick start](../README.md#quick-start): the reporter, the
plugin (`probaraNodeEvents`, which uploads) and the support file (which adds the command).

## Take a screenshot

```js
// cypress/e2e/checkout.cy.js
describe('Checkout', () => {
  it('pays by card', () => {
    cy.visit('/checkout');
    cy.probaraSnap('checkout');

    cy.contains('button', 'Pay').click();
    cy.probaraSnap('checkout-paid', { fullPage: true, mask: ['.order-number'] });
  });
});
```

`cy.probaraSnap` is a Cypress command: it runs in the order of the commands around it. Cypress takes
the picture (`cy.screenshot`), into a `probara-snap` folder of `screenshotsFolder`. The last log
line of the run is the page of the build:

```text
[probara] Sent 2 screenshots to the Snap build #1 (2 new files): https://app.probara.net/projects/SHOP/snap/01JD2K7M9Q4V6X8Z0B3C5E7G9H
```

A file Probara already holds is not uploaded again, so a run whose pages did not change uploads
nothing new. A run that takes no screenshot sends nothing to Probara Snap.

In a TypeScript project the command is typed once the support file imports
`@probara/cypress-reporter/support`.

## Names

A screenshot is identified by its test, its name, the browser, the viewport and the color scheme:
the same name in Chrome and in Firefox, or at two viewports, is two screenshots.

- A name must be unique within a test. Using one twice fails the test with
  `probaraSnap(): the name "checkout" is already used in this test`.
- Two tests may take the same name: each keeps its own screenshot.
- A retried test takes its screenshots again. Of each one, the last attempt that took it is sent, with the number of that
  attempt: one that only an earlier attempt reached is kept.

Each screenshot is linked to its test, and to the cases the test links
([linking](linking.md)).

Each screenshot also carries what Probara shows beside it: the reporter and its version, Cypress
and its version (`Cypress.version`), the browser version (`Cypress.browser.version`), the page's URL
when it is an `http` or `https` URL, the spec, and the retry and the `retries` of the test (the
`runMode` of its `retries`). The line of a test is not sent: Cypress's public API does not expose
it. A URL is sent as the page has it, query string included: keep secrets out of the URLs of the
pages you capture.

## What `cy.probaraSnap` does before the capture

It holds the page still and waits until it settled: each step below is on. Then Cypress takes the
screenshot and the page is given back as it was. When the page does not settle in 10 seconds
(`timeout`), the command fails and lists what is pending, such as `some images are still loading`.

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

CSS animations and transitions are stopped too (with Cypress's own `disableTimersAndAnimations`), unless
`animations` is `allow`. Set the viewport (`cy.viewport()`, or `viewportWidth` and
`viewportHeight`) so every run captures at the same size.

## One element

Chain the command to capture the element another one yields, with the page around it on demand:

```js
// cypress/e2e/cart.cy.js
describe('Cart', () => {
  it('shows the total', () => {
    cy.visit('/cart');
    cy.get('.total').probaraSnap('total', { padding: 8 });
  });
});
```

After a command that yields no element, such as `cy.visit()`, it captures the page. An element without a box of
its own, such as a wrapper of absolute children, one with `display: contents` or a line of an SVG, is captured as far as its
content shows. The command waits for an element that shows nothing up to `timeout`, then fails the test: an image of it
would show nothing.

## Options

<!-- snap-options-table -->

| Option               | Type                                      | Default                         | What it does                                                                                                             |
| -------------------- | ----------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `padding`            | `number \| number[]`                      | none                            | Pixels of the page around the element, on all sides or as in CSS: `[vertical, horizontal]`, `[top, right, bottom, left]` |
| `clip`               | `{ x, y, width, height }`                 | none                            | Capture this part of the page                                                                                            |
| `fullPage`           | `boolean`                                 | `false`                         | Take the whole scrollable page instead of the viewport                                                                   |
| `viewports`          | list, see [viewports](#viewports)         | the size of the page            | Take a screenshot at each of these sizes                                                                                 |
| `mask`               | `string[]`                                | none                            | Paint a box over the elements of these CSS selectors                                                                     |
| `maskColor`          | `string`                                  | `#FF00FF`                       | The color of the boxes                                                                                                   |
| `hide`               | `string[]`                                | none                            | Make the elements of these CSS selectors invisible, keeping their space                                                  |
| `remove`             | `string[]`                                | none                            | Take the elements of these CSS selectors out of the layout                                                               |
| `css`                | `string`                                  | none                            | CSS of the capture alone                                                                                                 |
| `animations`         | `'disabled' \| 'allow'`                   | `disabled`                      | `allow` leaves CSS animations and transitions running                                                                    |
| `stabilize`          | `boolean` or an object of steps           | `true`                          | The [steps](#what-cyprobarasnap-does-before-the-capture) that hold the page still                                        |
| `timeout`            | `number`                                  | `10000`                         | How long the page has to settle, and then the element to show, in milliseconds                                           |
| `onBeforeScreenshot` | `(element) => void`                       | `Cypress.Screenshot.defaults()` | Called right before the picture, with the page held still                                                                |
| `onAfterScreenshot`  | `(element, props) => void`                | `Cypress.Screenshot.defaults()` | Called right after the picture, with what Cypress says of the file                                                       |
| `diff`               | `'tolerant'`, another preset or detectors | the project's                   | How different the images must be to count as a change: see [comparison](#how-screenshots-are-compared)                   |
| `tag`                | `string \| string[]`                      | none                            | Tags of the screenshot                                                                                                   |
| `description`        | `string`                                  | none                            | What the screenshot shows, for its reviewer                                                                              |
| `locale`             | `string`                                  | the `lang` of `<html>`          | The language of the page, such as `es-CO`                                                                                |
| `baseName`           | `string \| string[]`                      | its own name                    | The names of the screenshots to compare with, the first that has a baseline                                              |

### For every screenshot of the run

`snapDefaults` (`PROBARA_SNAP_DEFAULTS`, as JSON) gives options to every capture, and an option of a capture
wins over its default:

```js
reporterOptions: {
  projectId: 'SHOP',
  snapDefaults: { hide: ['.chat-widget'], css: '.clock { visibility: hidden }' },
},
```

It takes `fullPage`, `mask`, `maskColor`, `hide`, `remove`, `css`, `animations`, `viewports`, `stabilize` and `timeout`. The elements are CSS selectors.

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

A page taller than the browser window is captured whole, in parts Cypress joins. Cypress cuts a page
**wider** than the window (1280 pixels in a headless run), and the run warns: open a larger window from
[`before:browser:launch`](https://docs.cypress.io/api/node-events/browser-launch-api).

## The screenshots of `cy.screenshot`

`snapScreenshots: true` (`PROBARA_SNAP_SCREENSHOTS=true`) sends the screenshots your specs already take with
`cy.screenshot` too. Cypress does not say which test took them, so each one is named after its spec and its own
name (`cypress/e2e/cart.cy.js total`), and is linked to no test. It gets none of the steps above: prefer
`cy.probaraSnap`.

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

A build belongs to a commit and a branch, read from the CI ([run references](configuration.md#run-references)), and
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

One `cypress run` sends one build, named `default`. To send several builds for one commit (a
desktop and a mobile run, say), give each `cypress run` its own `snapBuildName`
(`PROBARA_SNAP_BUILD_NAME`).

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
  `runCasesOnly`.
- It does not when you filter them by file (`--spec`), which Cypress uses to split a run across machines too. A
  command that always filters is your whole visual suite, and as a subset it would never have a baseline.
  Say it yourself when the filter leaves screenshots out:

```bash
PROBARA_SNAP_SUBSET=true npx cypress run --spec 'cypress/e2e/checkout/**'
```

`snapSubset: false` says that the run is whole, whatever its command.

## Skip the visual tests

When the status of Probara Snap is a required check, a run that takes no screenshots still has to send
a build. With `snapSkipped` it sends one that passes at once:

```bash
PROBARA_SNAP_SKIPPED=true npx cypress run
```

A job that runs no test at all does it with
[`probara snap skip`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#probara-snap-skip).

## A run without screenshots

A run that takes no screenshot sends no build. These do send one:

- **A run with `snapAllowEmpty: true`** (`PROBARA_SNAP_ALLOW_EMPTY=true`), for when a whole run without screenshots has to
  be seen, as after somebody deleted the last visual test. The build says that every screenshot of its baseline was
  removed: on a pull request it waits for a review, and on the default branch it is the next baseline.
- **A [part of the tests](#a-part-of-the-tests) with `snapAllowEmpty: true`**: in its build nothing is removed.
- **One of several machines with `snap: true`**, which only says that it is done.
- **A run with `snapSkipped`**, which [passes at once](#skip-the-visual-tests).

A required check waits for good when no build is sent. Set `snapAllowEmpty: true` in the runs of a part of the tests, and
[skip](#skip-the-visual-tests) the runs that never take a screenshot. The reporter warns when a part of the tests sent
no build, once any Snap option is set: without one, nothing says that the project has visual tests.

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
PROBARA_SNAP_MODE=monitoring PROBARA_SNAP_BUILD_NAME=production npx cypress run
```

[Probara Snap in CI](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/ci/snap.md) has
whole jobs: parallel ones, a part of the tests, a merge queue and a schedule.

## Specs split across machines

A `cypress run` is a build of its own unless you say otherwise. When the specs of one pipeline are
split across machines, set `snap: true` (`PROBARA_SNAP=true`) on **every** machine: each one then
joins one build by the nonce they share, and a last job completes the build with
[`probara snap finalize`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#probara-snap-finalize).

```js
// cypress.config.js
const { defineConfig } = require('cypress');
const { probaraNodeEvents } = require('@probara/cypress-reporter/setup');

module.exports = defineConfig({
  e2e: {
    reporter: '@probara/cypress-reporter',
    reporterOptions: { projectId: 'SHOP', snap: true },
    setupNodeEvents(on, config) {
      return probaraNodeEvents(on, config);
    },
  },
});
```

1. Every machine runs its specs with `snap` on. A machine whose specs took no screenshot joins the
   build too, which is why the option is needed and not only the screenshots.
2. A final job runs `npx @probara/cli snap finalize` after every machine, **even when tests
   failed**. Until then the build waits and nothing is compared.

The results of the machines need one run too. In GitHub Actions they share the one of the workflow
run, and the first machine that ends closes it: Probara then refuses the results of the others (409
`ci_run_closed`). Set `PROBARA_CLOSE_RUN: false` on every machine, and close the run in the final job:

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        spec: ['cypress/e2e/cart/**', 'cypress/e2e/login/**']
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npm ci
      - run: npx cypress run --spec '${{ matrix.spec }}'
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
          PROBARA_SNAP: true
          PROBARA_CLOSE_RUN: false

  probara:
    needs: test
    if: always()
    runs-on: ubuntu-latest
    env:
      PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
      PROBARA_PROJECT: SHOP
    steps:
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npx @probara/cli snap finalize
      - run: npx @probara/cli run close
        if: always()
```

On another CI each machine makes a run of its own, unless they share a `PROBARA_RUN_ULID`
([sharding](ci/sharding.md#create-the-run-report-from-each-machine-close-it)).

This works however Cypress splits the specs: Cypress Cloud `--record --parallel`, or `--spec` per
machine.

| Setting                                     | What it is                                                                                                                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `snap` (`PROBARA_SNAP`)                     | `true` on every machine of the split run                                                                                                                                           |
| `snapNonce` (`PROBARA_SNAP_NONCE`)          | What the machines and the final job share. Detected from the CI: the run id and attempt on GitHub Actions, the pipeline id elsewhere. Set it yourself when your CI is not detected |
| `snapBuildName` (`PROBARA_SNAP_BUILD_NAME`) | The same on every machine, and `--build-name` of the final job, when the commit gets several builds                                                                                |

The final job resolves the nonce and the build name the way the machines do, so on a detected CI
`probara snap finalize` needs no option beyond the token and the project.

- With `snap` on and no nonce (a CI that is not detected, or your own computer), nothing is sent and
  one line says how to set `PROBARA_SNAP_NONCE`.
- Leave `snap` off, and `PROBARA_SNAP_NONCE` unset, for a run on one machine: with either, the build
  waits for a finalize.
- A machine of a `--parallel` run without `snap` still joins the build when it took screenshots,
  and warns once that the option is missing: a machine without screenshots then sends nothing, and
  the finalize finds no build when none of them took any.
- A machine that joins after the finalize is refused. Re-running the pipeline is a new attempt on
  GitHub Actions and a new pipeline elsewhere, so it gets a new nonce and a new build.

## `cypress open`

In `cypress open` the command takes no screenshot and nothing is sent: a build belongs to a commit
of a `cypress run`.

## Failure screenshots

The screenshots Cypress takes of a failed attempt and the files a test attaches stay
[attachments](attachments.md#screenshots) of the result. With `snapScreenshots`, the ones of a failed attempt are
sent to Probara Snap too, as failures of the build linked to their test. That needs `attachScreenshots`, which is
on by default: a failure whose test is not known is left out. The screenshots of `cy.probaraSnap` are not
attached.

## When the upload fails

Like every reporting problem, a failed upload is logged and never changes the exit code of
`cypress run`. Each plan includes a number of Snap screenshots per month; once it is used up,
Probara refuses the screenshots of the job and one line says so, starting with
`[probara] Could not send the Snap screenshots:`. The test results are recorded all the same.

Without the plugin, the command takes nothing and the browser console says so once:
`cy.probaraSnap() takes no screenshot: the Cypress config registers no plugin of @probara/cypress-reporter (probaraNodeEvents)`.

To fail the run when its screenshots were not sent, set `snapFailOnUploadFailure: true`
(`PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE=true`). Every test keeps its own result, `npx cypress run` keeps its final table and exits 1,
or the number of failed tests, and the log says why, starting with `The run fails because its Snap screenshots were not sent`. `PROBARA_ENABLED=false` never
fails a run.

It fails on whatever keeps the screenshots of the run from Probara: no token or project, a Snap option with a wrong value, a refused upload. A run
that took no screenshot and does not set `snap: true`, one with `snap: false`, and a wrong option of another feature never fail for it.

Before Cypress 16, and with its module API (`cypress.run()`), Cypress stops with that error instead, without its final table.

Without the plugin, the command itself fails the test when `snapFailOnUploadFailure` is in the `reporterOptions`, unless
`PROBARA_ENABLED` or `PROBARA_SNAP` is `false`. The variable `PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE` is not read there: set
the option, or register the plugin.
