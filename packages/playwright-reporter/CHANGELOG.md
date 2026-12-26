# @probara/playwright-reporter

## 0.8.0

### Minor Changes

- [#65](https://github.com/cynch-me/probara-sdk/pull/65) [`bd2c0bc`](https://github.com/cynch-me/probara-sdk/commit/bd2c0bc7397db16ada68a888a2b9faae37b4ba6e) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Send the result statuses of your organization. `statusMapping` and `statusFilter` take the slug of any status, and a key of the mapping can be the framework's own name of one (`timedOut=environment`). A test sets its own status with `probara.status('known_issue')`, a `probara_status` annotation or property, or a `@probara_status:known_issue` tag. A slug your organization does not have is sent as the original status, with a warning.

  In TypeScript, `ResultStatus` gains `invalid`, and the status of a report entry, the values of `StatusMapping` and the status `applyStatusRules` returns are now a `string`: code that lists the four statuses one by one has to take any other too. A results file that maps to a custom status needs this version of `@probara/cli` to import it.

### Patch Changes

- Updated dependencies [[`bd2c0bc`](https://github.com/cynch-me/probara-sdk/commit/bd2c0bc7397db16ada68a888a2b9faae37b4ba6e)]:
  - @probara/core@0.13.0

## 0.7.0

### Minor Changes

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`b5119f2`](https://github.com/cynch-me/probara-sdk/commit/b5119f20609654e47f74a78193cdd6555cfc2586) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The commit of a SHA-256 repository, of 64 characters, is sent with a run from GitHub Actions. It was left out with a warning.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A run that takes no screenshot can send its Probara Snap build all the same, in which every screenshot of the baseline
  is removed: `snapAllowEmpty` (`PROBARA_SNAP_ALLOW_EMPTY`) in the reporters, `--allow-empty` in `probara snap upload`.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`5543cf4`](https://github.com/cynch-me/probara-sdk/commit/5543cf41c362b18ca203603cdd4f5f934a733fed) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The annotations of a test go to Probara Snap with the file and line that declare them.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A Probara Snap build of a branch without a pull request is compared with the default branch, and no
  longer with an earlier build of its own branch, which hid changes nobody had accepted. In a checkout of
  the test merge of a pull request, the baseline is the commit of the base branch that was merged. One
  warning says when the git history cannot be read and the build may get no baseline.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`31497d2`](https://github.com/cynch-me/probara-sdk/commit/31497d27298654702d44192d1b15bbef5c65c33d) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A Probara Snap build says more of its run: the title and the author of the commit, the commit the CI built apart
  from the head of the pull request, the CI with its run and attempt, the pull requests of a merge queue, the
  result of the tests of each shard, and the `baseName` of a renamed screenshot. With them, **Re-run failed jobs**
  of GitHub Actions keeps the screenshots of the shards that did not run again.

  New options `snapMode`, `snapSubset`, `snapSkipped`, `snapReferenceBranch` and `snapReferenceCommit`, with their
  `PROBARA_SNAP_*` variables. A run of only the changed, the related or the last failed tests is sent as a subset on
  its own, so the screenshots it does not take are not removed ones.

  Without a base branch from the CI or an option, the one of the Snap settings of the project is used. When
  Probara refuses a job that disagrees with the build it joins, the log names what differs.

  `@probara/core` exports `resolveSnapSubset`, `snapUploadSettings`, `findSnapBuild` and the type
  `SnapAdapterOptions`. The summary of `uploadSnapScreenshots` has two more statuses, `skipped` and `dry-run`.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Say how the screenshots of a whole run are compared, without changing the settings of the project: `snapDiff`
  (`PROBARA_SNAP_DIFF`) in the reporters and `--diff` in `probara snap upload`. The `diff` of a screenshot wins.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Send Probara Snap screenshots from GitHub Actions without storing a token. A job with the permission `id-token: write`
  signs in with its own identity, and the pull request of a fork as itself, once the Snap settings of the project allow it. On a release, a tag or a `repository_dispatch`, Probara answers the
  branch and the pull request of the build when the job knows none. A `PROBARA_BRANCH` that is not the one of the job is
  refused, not ignored.
  A `PROBARA_API_TOKEN`, an app token or an upload key of the project, is always used first.

  A job without a token and with the `snap` option sends only its screenshots, and its log says that the test results
  were left out; the pull request of a fork that reports with its `GITHUB_TOKEN` sends both. `probara snap upload`, `skip`, `finalize` and `wait` sign in the same way.

  The sign-in never follows a redirect, tries again after the `Retry-After` of a 429, and takes at most 30 seconds. A
  renewal that fails does not end an upload while its token still works.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap knows the pull request, the head commit and the branch of a build on more CI providers:
  the pull or merge request of GitLab CI, CircleCI, Azure Pipelines, Jenkins, Bitbucket Pipelines and
  Buildkite, the `pull_request_target`, `workflow_run` and `check_run` events of GitHub Actions, the open
  pull request of a GitHub push (with `GITHUB_TOKEN`), and Travis CI, Bitrise and Heroku CI. Without a CI
  it takes the commit and the branch git has checked out. A commit of a SHA-256 repository is taken too. `PROBARA_SNAP_BASE_BRANCH` and
  `PROBARA_SNAP_PULL_REQUEST` override what is detected, as do `snapBaseBranch` and `snapPullRequest` in
  the reporters and `--commit`, `--branch`, `--base-branch` and `--pull-request` in `probara snap upload`.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New option `snapDefaults` (`PROBARA_SNAP_DEFAULTS`, as JSON): the capture options of every `probaraSnap` of the run, such as
  `hide`, `mask`, `css` and `stabilize`. An option of a capture wins over its default.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap knows the commit, the branch and the pull request of the `deployment`, `deployment_status` and
  `repository_dispatch` runs of GitHub Actions, such as the ones that follow a deployment of Vercel. The branch of a
  deployment is `deployment/<environment>`, so the preview of a commit of the default branch is never its baseline. The pull
  request is looked up with `GITHUB_TOKEN`; a job that signs in without a token sends its deployment without one.
  A commit that is not checked out never takes the name of the branch that is.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - **Breaking:** the `threshold` of a Probara Snap screenshot is gone, in the options of `probaraSnap`, the parameters of a
  story, the `.probara.json` files of `probara snap upload` and the screenshots of `uploadSnapScreenshots`. It is an
  error now. Use `diff` in its place, with a preset or detectors:

  ```diff
  - await probaraSnap(page, 'checkout', { threshold: 0.2 });
  + await probaraSnap(page, 'checkout', { diff: 'sensitive' });
  ```

  The presets are `strict`, `sensitive`, `standard`, `tolerant` and `relaxed`. For a value of your own, write
  `diff: { detectors: [{ colorThreshold: 0.2, minDiffArea: '4px' }] }`.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`3cfd30f`](https://github.com/cynch-me/probara-sdk/commit/3cfd30f8f406a69f4f6494ecfee5e99ed2ab7617) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A Snap capture of an element that is missing or shows nothing waits for it up to `timeout`, then fails with its selector
  instead of sending an empty image. An element without a box of its own is captured as far as its content shows, and a story with
  its portals and its absolute content. `timeout` over 4 seconds now works in `cy.probaraSnap`. In a story, `element` is looked for in the story first and never matches what Storybook hides in
  the page.

  The packages no longer ship source maps that point to files they do not have, which Vite warned about.
  `probara snap finalize` counts every screenshot the machines sent, ARIA snapshots included.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New option `snapFailOnUploadFailure` (`PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE`): the run fails when its Probara Snap
  screenshots could not be sent, for whatever reason: a refused upload, no token or project, or a wrong Snap option. The log says why. Every test keeps its own result. Quarantine never excuses such a run, under `probara run` either. It is off by default.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`2e9ab5c`](https://github.com/cynch-me/probara-sdk/commit/2e9ab5cb70df2210180f92b95d9255a35e66ac0c) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - In browser mode, `probaraSnap` captures an element, a `clip` or a full page that does not fit in the frame of the
  test at its real size, and calls `after` once each capture is taken, as documented.

  For adapters: `@probara/vitest-reporter/browser` and `@probara/playwright-reporter/capture` give the capture
  without the reporter, and a screenshot can carry the `story` it shows.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap takes PNG, JPEG, WebP, AVIF and GIF images of up to 50 MiB. `probaraSnap` in Playwright, in Vitest with the
  Playwright provider, and in Storybook takes `type: 'jpeg'` and its `quality`.

  `probara snap upload` sends every image of the directory, a `.aria.yml` file as the ARIA snapshot of the image of the same
  name, and the texts `--files` names. `probara snap download` writes each file with the extension of its type.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap builds hold more than images: ARIA snapshots, shown with the screenshot they were taken with, texts, and
  the screenshots of failed tests. A screenshot also carries its `description`, its tags, its locale, the trace of its
  test, its story, and the repetition of the test it is of. What is over a limit is cut or left out with a warning, long names too, and past the 5,000
  files of a job the last traces, then the last ARIA snapshots.

  `@probara/core` adds `getSnapScreenshotFile` to its client, which downloads any screenshot, texts too, and the fields
  `kind`, `parentName`, `repeat` and `trace` of a screenshot. Playwright sends its screenshots of failures when the run
  takes part in Probara Snap, and Cypress when `snapScreenshots` is on.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A nonce that was set (`PROBARA_SNAP_NONCE`, `snapNonce`, `--nonce`) without a shard no longer completes
  the Probara Snap build at the first job. The jobs join one build, which waits for `probara snap
finalize`: add that command after them, or remove the nonce from a run of a single job, which is a build
  of its own.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Save the screenshots of a run now and send them later, for pipelines that cache their tests, such as Turborepo and Nx.
  With `snapOutput` (`PROBARA_SNAP_OUTPUT`) a reporter writes them to a folder, without a token, and
  `probara snap upload <folder>...` sends all that the reporter would have. It takes several folders at once, and refuses a
  file that is missing or outside of the folder. Each build name and shard has its own folder: a run replaces its own and logs what another run left, and `probara snap upload`
  logs which builds it sends, from which run.

  `probaraSnap` and `probaraAriaSnapshot` of `@probara/playwright-reporter` work in a plain script too, with `output`.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`2246373`](https://github.com/cynch-me/probara-sdk/commit/2246373f2fbeb951c615f9e3ea1525cb3994cf13) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probaraSnap` captures an element, a locator or a frame, with `before` and `after` hooks, and
  `probaraAriaSnapshot` captures ARIA snapshots. `snapBuildName` can choose
  a build per test. With `--repeat-each`, each repetition keeps its own screenshots: together they made Probara
  refuse the upload. Of a new test repeated by `repeatNewTests`, one of each screenshot is sent, from the first copy that took it. `snapScreenshots` (`PROBARA_SNAP_SCREENSHOTS`) sends the screenshots Playwright takes by itself, in the order of the pages of each test. A page without a viewport, such as an Electron window, says the size of its window. The reporter warns when Chromium runs without `--disable-lcd-text` and `--font-render-hinting=none`.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`1ef3081`](https://github.com/cynch-me/probara-sdk/commit/1ef30818d0c08d0e61f0872111ccd4a2b2b8304a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Two projects of one Playwright or Vitest config that run the same test send two screenshots, each with its project
  (`test.project`): together they made Probara refuse the upload. A project with a name is sent also when the config has only one, so adding a second keeps the history of the first. A screenshot that only
  an earlier attempt of a retried test took is kept, with the number of that attempt.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`0aecb49`](https://github.com/cynch-me/probara-sdk/commit/0aecb4980891cbe3b65a228094bfa5d316ad923f) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probaraSnap` holds the page still before a Probara Snap screenshot: it waits for fonts, images and
  `aria-busy` elements, pauses GIFs and SVG animations, and hides carets and scrollbars. A page that does not
  settle in 10 seconds fails the call with what is pending; `stabilize` and `timeout` change it. Expect
  differences against baselines taken before.

  New options: `viewports`, `padding`, `clip`, `maskColor`, `css`, `animations`, `diff`, `tag`, `description`,
  `locale` and `baseName`, and the attribute `data-probara-snap` (`transparent`, `removed`, `blackout`).

  `@probara/core` exports `createSnapPage`, `settleSnapPage` and `checkSnapOptions` for adapters, in place of
  `checkSnapThreshold`, `snapStabilizingCss`, `SNAP_HIDE_ATTRIBUTE` and `SNAP_MASK_ATTRIBUTE`.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`46b7a6b`](https://github.com/cynch-me/probara-sdk/commit/46b7a6bdf138aab0b185dd4e57dead4db4e86130) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Warn when a run of a part of the tests took no screenshot and sent no Probara Snap build, since a check that requires
  one would wait for good. The warning names the option that sends it.

### Patch Changes

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`a41bc87`](https://github.com/cynch-me/probara-sdk/commit/a41bc878655d9c7c76e8925f678511920c8be75a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Only the pull request of a fork exchanges its `GITHUB_TOKEN` to report. A pull request of the repository itself without
  `PROBARA_API_TOKEN` did it too, and was told that Probara refuses its fork. The message now says that such a job can
  have the secret.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`a41bc87`](https://github.com/cynch-me/probara-sdk/commit/a41bc878655d9c7c76e8925f678511920c8be75a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The log says when `failOnFlakyTests` is what fails a run, and names the flaky tests. Quarantine does not excuse a test
  that failed and passed on a retry.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap sends as many commits of the git history as the API takes, and no longer a fixed number. A shallow clone is
  deepened in steps, up to 5,000 commits and for about a minute.
- Updated dependencies [[`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`a41bc87`](https://github.com/cynch-me/probara-sdk/commit/a41bc878655d9c7c76e8925f678511920c8be75a), [`b5119f2`](https://github.com/cynch-me/probara-sdk/commit/b5119f20609654e47f74a78193cdd6555cfc2586), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`5543cf4`](https://github.com/cynch-me/probara-sdk/commit/5543cf41c362b18ca203603cdd4f5f934a733fed), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`31497d2`](https://github.com/cynch-me/probara-sdk/commit/31497d27298654702d44192d1b15bbef5c65c33d), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`928ed83`](https://github.com/cynch-me/probara-sdk/commit/928ed83b1e9881e89d85f38d59f4176f883bb26d), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`3cfd30f`](https://github.com/cynch-me/probara-sdk/commit/3cfd30f8f406a69f4f6494ecfee5e99ed2ab7617), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`2e9ab5c`](https://github.com/cynch-me/probara-sdk/commit/2e9ab5cb70df2210180f92b95d9255a35e66ac0c), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`1ef3081`](https://github.com/cynch-me/probara-sdk/commit/1ef30818d0c08d0e61f0872111ccd4a2b2b8304a), [`0aecb49`](https://github.com/cynch-me/probara-sdk/commit/0aecb4980891cbe3b65a228094bfa5d316ad923f), [`46b7a6b`](https://github.com/cynch-me/probara-sdk/commit/46b7a6bdf138aab0b185dd4e57dead4db4e86130), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183)]:
  - @probara/core@0.12.0

## 0.6.0

### Minor Changes

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`49f29ed`](https://github.com/cynch-me/probara-sdk/commit/49f29ed49fab9d5b2eb3d8cbe886a63f0a73094c) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A pull request from a fork can report its results in GitHub Actions, where it gets no API token. The
  job exchanges its own `GITHUB_TOKEN` (or `PROBARA_GITHUB_TOKEN`, or the `githubToken` option) for a
  short credential that reads which tests are quarantined and sends the results of that workflow run.
  The project must accept reports from forks. When Probara refuses, one warning says so and the exit
  code of the tests stays. An API token always wins.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`2d85032`](https://github.com/cynch-me/probara-sdk/commit/2d85032164e2200aea6126953bcdc8591bbe7eba) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The jobs of one GitHub Actions workflow run report into one run with nothing to set up: a job that ends
  after another one closed the run opens it again, also when the first one uploaded files.
  The test context (`/test-context`) gives every job the shared run, too. `PROBARA_CLOSE_RUN=false` with a final
  `probara run close` is optional. Only a run that somebody closed while it was open, in Probara or by its ULID, or
  aborted refuses a job (409 `ci_run_closed`), and the message says so.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`118511b`](https://github.com/cynch-me/probara-sdk/commit/118511b69160b0e9144edfc1d2b5f31bbb5e9824) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The tags a test has in its own tool reach its case without a helper: those of a Playwright test, of a Cucumber
  feature, rule, scenario or examples, and of the configuration of a Cypress test (`{ tags: '@smoke' }`), as
  those of a Vitest test already did. The leading `@` is dropped, and case ids and Probara's own tags are left
  out. A case that exists gets the tags it does not have, and a report never removes one.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`f7c92f7`](https://github.com/cynch-me/probara-sdk/commit/f7c92f7357c864ed242234b0ddd833047d169fa4) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A test that Playwright interrupted, because `maxFailures` (`-x`) or Ctrl+C stopped the run, is reported as
  skipped with the note `Interrupted: the run stopped before it ended`, as Playwright counts it. It was reported as
  failed. An interrupted retry is not reported: the attempt that failed before it stands.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`835fced`](https://github.com/cynch-me/probara-sdk/commit/835fced7cb5098f209a8faee12ee945c8cafe900) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A new Playwright test is repeated by how long its first attempt took, as in the other reporters: take
  `test` and `expect` from `@probara/playwright-reporter/repeats`, or join it to yours with `mergeTests`.
  A test with the `test` of `@playwright/test` is still repeated by its timeout, and so is every new test of a
  run with `maxFailures` (`-x`). A serial group repeats whole or not at all, by the time of all its tests, and only
  when all of them are new.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`cd3db87`](https://github.com/cynch-me/probara-sdk/commit/cd3db87fc1a40ee121f34cffc4f7d374f19a7b8c) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The quarantine of one combination of parameters excuses that combination only, never a wider one, and a
  combination set to never quarantine always fails the job. Parameters that the case does not declare do not
  count.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`fb23b94`](https://github.com/cynch-me/probara-sdk/commit/fb23b94c047a86660410d1783de6cc9febcc2f4a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The tests a project does not know yet can run several times, so a flaky one shows before it is merged. The
  project turns it on in its stability settings. Vitest needs nothing else, Jest needs the setup file of the
  reporter, Cucumber its plugin (`@probara/cucumber-reporter/plugin`), Cypress its support file
  (`@probara/cypress-reporter/support`), and Playwright (1.62 or later)
  `repeatNewTests: true` with `repeatEach: 11`. `PROBARA_REPEAT_NEW_TESTS=0` turns it off for a run.

  A repeated test passes only with an attempt that is known to have passed: one that always throws, times out,
  fails in a hook or skips itself fails the run. So does one that passes in one project and always fails in
  another.

  A test linked by a case id is new until one of its cases has a result. A test that cannot run twice opts
  out: `probara.noRepeat()` in Jest, Vitest, Cypress and Playwright, the annotation `probara_no_repeat` in Playwright,
  and the tag `@probara_no_repeat` in Cucumber.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`fb23b94`](https://github.com/cynch-me/probara-sdk/commit/fb23b94c047a86660410d1783de6cc9febcc2f4a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Reports say which execution of the CI job made them (`source.machine`, `PROBARA_MACHINE`, read from the CI),
  so Probara never compares two legs of a matrix as attempts of one test. Name each leg with `variant`
  (`PROBARA_VARIANT`) to give its tests a history of their own.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`fb23b94`](https://github.com/cynch-me/probara-sdk/commit/fb23b94c047a86660410d1783de6cc9febcc2f4a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A failure of a test quarantined in Probara no longer fails the job. When nothing but quarantined tests
  failed, Playwright, Jest, Vitest and Cucumber exit 0; Cypress does with `probara run -- cypress run`. Any
  other failure (a hook, a file that does not load, an unhandled error, a bail), or a Probara that cannot be
  reached, keeps the exit code. `quarantine: false` (`PROBARA_QUARANTINE=0`) turns it off, and
  `quarantine: 'dry-run'` only logs what it would do.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`3b865c8`](https://github.com/cynch-me/probara-sdk/commit/3b865c8558158278dd94283ac93d56e9d149cc3f) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Every report now says where it comes from, so Probara can tell a flaky test from a change that
  broke it: the CI provider (GitHub Actions, GitLab CI, CircleCI, Azure Pipelines, Jenkins, Bitbucket
  Pipelines, Buildkite, Travis CI, TeamCity, AWS CodeBuild, Google Cloud Build, Drone, Semaphore, and
  Bamboo and Evergreen), the repository, branch, commit and author, the pull request, the workflow, the job and the shard. A
  job of Depot CI is sent as GitHub Actions, whose workflows it runs, with the links of Depot. A pull request build reports the head commit of the pull request, not the temporary merge commit.
  Outside a CI, the branch and the commit come from git. A CI without a run id warns: set
  `PROBARA_CI_RUN_ID`. Each result carries its attempt, its error,
  its file relative to the repository and the code owners of that file (`CODEOWNERS`).

  A failed result carries the last 16,000 characters of what the test printed: `<system-out>` and
  `<system-err>` in the imports, and the console in the Playwright, Jest, Vitest and Cypress reporters
  with `captureOutput`, which stays off by default.

  New options: `variant` (`PROBARA_VARIANT`), `codeowners` (`PROBARA_CODEOWNERS`), and in `source`
  `ci`, `pullRequestUrl`, `ciJobUrl` and `shard`. A result can name the path its owners are looked up by (`ownersPath`). Each field of `source` has a `PROBARA_*` variable.
  The `is_flaky` case field is gone: Probara works it out from the results.

### Patch Changes

- Updated dependencies [[`1cd21d6`](https://github.com/cynch-me/probara-sdk/commit/1cd21d603966dd4f12a7b91be11e4ddf58482238), [`49f29ed`](https://github.com/cynch-me/probara-sdk/commit/49f29ed49fab9d5b2eb3d8cbe886a63f0a73094c), [`2d85032`](https://github.com/cynch-me/probara-sdk/commit/2d85032164e2200aea6126953bcdc8591bbe7eba), [`118511b`](https://github.com/cynch-me/probara-sdk/commit/118511b69160b0e9144edfc1d2b5f31bbb5e9824), [`cd3db87`](https://github.com/cynch-me/probara-sdk/commit/cd3db87fc1a40ee121f34cffc4f7d374f19a7b8c), [`3b865c8`](https://github.com/cynch-me/probara-sdk/commit/3b865c8558158278dd94283ac93d56e9d149cc3f), [`fb23b94`](https://github.com/cynch-me/probara-sdk/commit/fb23b94c047a86660410d1783de6cc9febcc2f4a), [`fb23b94`](https://github.com/cynch-me/probara-sdk/commit/fb23b94c047a86660410d1783de6cc9febcc2f4a), [`3b865c8`](https://github.com/cynch-me/probara-sdk/commit/3b865c8558158278dd94283ac93d56e9d149cc3f)]:
  - @probara/core@0.11.0

## 0.5.0

### Minor Changes

- [#41](https://github.com/cynch-me/probara-sdk/pull/41) [`ba83437`](https://github.com/cynch-me/probara-sdk/commit/ba834374df9bfbf9a2bc64ce79ec8c3adefbc439) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Errors during test runs: `import { test, expect } from '@probara/playwright-reporter/test-context'`
  gives every page of a test `globalThis.__PROBARA_TEST_CONTEXT__ = { runUlid, automationKey }` and
  `request`, its page navigations and its requests to the page's own origin the `probara-test-context`
  header (requests to other origins go out unchanged, so it never causes a CORS preflight), with the
  run the reporter reports into and the key it sends the test with, so `@probara/browser` and
  `@probara/node` link the app's errors to that test's result. When a test file uses it, the reporter
  creates the run as the tests begin and hands it to the workers through `PROBARA_TEST_CONTEXT_FILE`.
  Without the reporter or its configuration, nothing is added and no test fails.

### Patch Changes

- Updated dependencies [[`4062e1e`](https://github.com/cynch-me/probara-sdk/commit/4062e1eaa45c09709ea0b526bcd00c794803fd4b)]:
  - @probara/core@0.10.0

## 0.4.0

### Minor Changes

- [#31](https://github.com/cynch-me/probara-sdk/pull/31) [`6296481`](https://github.com/cynch-me/probara-sdk/commit/6296481296f31fb9504ae9ed6670e89a709cca63) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap: `probaraSnap(page, name, options?)` takes a screenshot for visual comparison. It
  waits for the fonts, stops animations, hides the caret and applies the masking (`mask`, `hide`,
  `remove`, and the `data-probara-snap-mask` and `data-probara-snap-hide` attributes) before the
  capture. The reporter uploads the screenshots at the end of the run as one build of the commit,
  and the shards of a CI run join one build: set `snap: true` (`PROBARA_SNAP`) in every shard, so
  a shard without screenshots completes the build too. Two options name the build and the nonce its shards
  share: `snapBuildName` (`PROBARA_SNAP_BUILD_NAME`) and `snapNonce` (`PROBARA_SNAP_NONCE`).

### Patch Changes

- [#31](https://github.com/cynch-me/probara-sdk/pull/31) [`7a8647b`](https://github.com/cynch-me/probara-sdk/commit/7a8647b0c1979a9856912f1f08935a36486c9900) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap: each screenshot carries `test.captureIndex`, its position among the screenshots its
  test took in the attempt that was sent, from 0. The build page orders the journey of a test by it.

- [#31](https://github.com/cynch-me/probara-sdk/pull/31) [`02b9bd5`](https://github.com/cynch-me/probara-sdk/commit/02b9bd5270d2ebfc7a74ea2399cf21f02d58b121) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap reads a GitHub Actions merge queue run (`merge_group`): the build keeps its queue branch
  (`gh-readonly-queue/<base>/pr-<n>-<sha>`), and sends `<base>` as its base branch and `<n>` as its
  pull request, so Probara compares it with its base branch like a pull request build.

- [#31](https://github.com/cynch-me/probara-sdk/pull/31) [`64e6092`](https://github.com/cynch-me/probara-sdk/commit/64e6092c3775ef9a7f1f89bf5ecaf14560c0fa77) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap: a build sends the commits Probara picks its baseline among (`parentCommits`): the
  merge base of the commit and the base branch of its pull request, then its ancestors, at most 300,
  or the commit and its ancestors on a push. They are read from the git checkout, and a shallow clone
  is deepened from `origin`, so the CI needs no `fetch-depth: 0`. Without git or its history the
  build is still sent, without them. `uploadSnapScreenshots` takes the checkout as `cwd`.

- [#31](https://github.com/cynch-me/probara-sdk/pull/31) [`27f8e30`](https://github.com/cynch-me/probara-sdk/commit/27f8e309179deabacf7609beaa4db091f25aae9e) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap: every screenshot carries the metadata Probara shows beside it. `uploadSnapScreenshots`
  sends the package that uploads (`sdk`, `@probara/core` unless the caller names its own), and a
  screenshot may carry its browser version, the URL of its page (only an `http` or `https` URL), the
  automation library and its version, and where its test is declared, its retries, annotations and
  tags. Values the Snap API would refuse are left out, and the screenshot is still sent. The
  Playwright reporter sends `@playwright/test` and its version, the browser version, the page's URL,
  the test's line and column, its `retries`, annotations and tags; the Cypress reporter sends Cypress
  and its version, the browser version, the page's URL and the test's `retries`; the Vitest reporter
  sends Vitest and its version, the page's URL, the test's `retries`, annotations, tags and location;
  `probara snap upload` names `@probara/cli`.
- Updated dependencies [[`b3bc1b3`](https://github.com/cynch-me/probara-sdk/commit/b3bc1b33c048d46542baee40cd603be2e0501e95), [`0e1cf3f`](https://github.com/cynch-me/probara-sdk/commit/0e1cf3feaad58597722f35cce00b64903a6a9ea4), [`a450722`](https://github.com/cynch-me/probara-sdk/commit/a4507220f633f67a9d14f4b9f44a4562dfed3fa8), [`7a8647b`](https://github.com/cynch-me/probara-sdk/commit/7a8647b0c1979a9856912f1f08935a36486c9900), [`f13d525`](https://github.com/cynch-me/probara-sdk/commit/f13d52564e47799ef8de85137c31631d092eaad4), [`6296481`](https://github.com/cynch-me/probara-sdk/commit/6296481296f31fb9504ae9ed6670e89a709cca63), [`02b9bd5`](https://github.com/cynch-me/probara-sdk/commit/02b9bd5270d2ebfc7a74ea2399cf21f02d58b121), [`64e6092`](https://github.com/cynch-me/probara-sdk/commit/64e6092c3775ef9a7f1f89bf5ecaf14560c0fa77), [`27f8e30`](https://github.com/cynch-me/probara-sdk/commit/27f8e309179deabacf7609beaa4db091f25aae9e)]:
  - @probara/core@0.9.0

## 0.3.2

### Patch Changes

- Updated dependencies [[`f59373a`](https://github.com/cynch-me/probara-sdk/commit/f59373afc9f54d1aea9398ca95d95bbab10414a0), [`06c987a`](https://github.com/cynch-me/probara-sdk/commit/06c987af3f5379595fb841a5ed5903ddf1153061), [`2c62754`](https://github.com/cynch-me/probara-sdk/commit/2c627546e9dd8f391c6e7686893992c7d56c2c0b)]:
  - @probara/core@0.8.0

## 0.3.1

### Patch Changes

- [#16](https://github.com/cynch-me/probara-sdk/pull/16) [`462fc2c`](https://github.com/cynch-me/probara-sdk/commit/462fc2c8a3a8b758475f1fae608dc924ec5ad779) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Published from GitHub Actions with npm provenance, so npm shows the commit and workflow that built each version.
- Updated dependencies [[`462fc2c`](https://github.com/cynch-me/probara-sdk/commit/462fc2c8a3a8b758475f1fae608dc924ec5ad779)]:
  - @probara/core@0.7.1

## 0.3.0

### Changed

- **Breaking, needs an action:** a test's automation key no longer ends with its Playwright project
  (`[project=chromium]`). The projects of a test share one key and one case, and the project is sent
  as the `project` parameter of each result. A test reported before this version is not matched by the
  next run, which creates a new case
  ([upgrading](docs/upgrade.md#030-the-parameters-are-not-part-of-the-key)).

### Added

- The `project` of each result is sent as a context parameter, listed in `contextParameters`: shown on the
  result, never a parameter of a case a report creates. It needs a server that accepts `contextParameters`,
  released together with the parameterized test cases server change.

## 0.2.0

### Added

- In GitHub Actions the run's source names the workflow run (`provider`, `repository`, `ciRunId`,
  `ciRunAttempt`) along with the commit author, pull request, workflow and job, so every job of one
  workflow run that reports without `run.ulid` goes into one run
  ([GitHub Actions](docs/ci/github-actions.md#parallel-jobs-one-run)). The
  new `source` fields override them one by one.
- A job that reports after the run of its workflow run was closed (409 `ci_run_closed`) stops
  sending and logs why.
- Parallel GitHub Actions jobs share the run of their workflow run by leaving it open with
  `closeRun: false` (or `PROBARA_CLOSE_RUN=false`) and closing it from a final job with
  `probara run close`; `closeRun` keeps its default, so a single job still closes its run.

### Changed

- With `provider: github_actions`, a source commit that is not a 7 to 40 character hex SHA is left
  out with a warning.

## 0.1.0

The first version of the reporter, and the first one published on npm.

### Added

- A Playwright reporter, `['@probara/playwright-reporter']` in `playwright.config`, that sends
  every attempt of a run to one Probara run, closed at the end, configured by its options and
  `PROBARA_*` variables, options first ([configuration](docs/configuration.md)). Requires Node.js
  22.12 and `@playwright/test` 1.42 or later.
- Linking by `probara_case` annotations, case ids in titles and `probara.id()`, every source
  together; a test linked to several cases is sent once per case. The automation keys equal those
  `probara import junit` gives Playwright's JUnit reporter, so a project can switch without losing
  a case ([linking](docs/linking.md)).
- Statuses with Playwright's verdict: `test.fail()` honored, timeouts and interruptions failed,
  skip reasons in the notes; `statusMapping` and `statusFilter` ([statuses](docs/statuses.md)).
  Every retry is a result of its own ([retries](docs/retries.md)).
- Steps from `test.step` and the hooks that run steps, nested, with status, duration, error and
  the files attached inside them (Playwright 1.50 and later) ([steps](docs/steps.md)).
- Attachments: screenshots, videos, traces, error context, `testInfo.attach()` bodies and files,
  named after the attachment when Playwright hashed the file name; `captureOutput` attaches stdout
  and stderr ([attachments](docs/attachments.md)).
- `probara.*` helpers for tests, hooks and fixtures: `id`, `title`, `suite`, `comment`, `ignore`,
  `tags`, `fields` (system and custom fields by name), `parameters`, `attach` and
  `step(action, expected, data)`, which declares the steps of a case the report creates
  ([metadata](docs/metadata.md)).
- Runs by name: environment, milestone, test plan, configurations, description and tags; the CI
  source detected on seven CI providers ([run options](docs/runs.md)).
- One run for sharded pipelines, with `merge-reports` or `probara run create` and
  `PROBARA_RUN_ULID` ([sharding](docs/ci/sharding.md)), and guides for GitHub Actions, GitLab CI,
  CircleCI, Azure Pipelines, Jenkins, Bitbucket Pipelines and Buildkite.
- Several Probara projects in one suite: `projects` and `run.ulids`, each result into a run of its
  case's project ([several projects](docs/multi-project.md)).
- A results file (`resultsFile`) for what could not be sent, or every attempt with reporting off,
  sent later by `probara import results 'probara-results*.json'`. A file already there is never
  touched: the reporter writes to its first free sibling (`probara-results-2.json`, ...), and every
  write is atomic ([results file](docs/results-file.md)). The bodies stored next to the file, in
  `<name>-attachments/`, are referenced relative to it, so the file and that folder can move
  together; the files of the output folder keep their absolute paths. A results file is trusted
  input: its attachments are uploaded from the paths it names, so import only the files your own
  jobs wrote. The import leaves out, with a warning, an attachment whose relative path leads
  outside the folder of the file; absolute paths are kept.
- The reporter never throws into Playwright and never changes its exit code; reporting problems
  are logged on stderr, never with the token.
- `assignFailedTo` (`PROBARA_ASSIGN_FAILED_TO`) asks every report to assign each run case it
  leaves failed and without an assignee to one of up to 20 members, in turn
  ([configuration](docs/configuration.md#options)).
