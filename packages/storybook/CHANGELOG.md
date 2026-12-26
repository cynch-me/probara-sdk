# @probara/storybook

## 0.1.1

### Patch Changes

- Updated dependencies [[`bd2c0bc`](https://github.com/cynch-me/probara-sdk/commit/bd2c0bc7397db16ada68a888a2b9faae37b4ba6e)]:
  - @probara/core@0.13.0
  - @probara/vitest-reporter@0.7.0

## 0.1.0

### Minor Changes

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A run that takes no screenshot can send its Probara Snap build all the same, in which every screenshot of the baseline
  is removed: `snapAllowEmpty` (`PROBARA_SNAP_ALLOW_EMPTY`) in the reporters, `--allow-empty` in `probara snap upload`.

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

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The `modes`, `viewports`, `disable` and `disableSnapshot` of `parameters.chromatic` are read as they are. The same setting
  under `parameters.probara` wins.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Send Probara Snap screenshots from GitHub Actions without storing a token. A job with the permission `id-token: write`
  signs in with its own identity, and the pull request of a fork as itself, once the Snap settings of the project allow it. On a release, a tag or a `repository_dispatch`, Probara answers the
  branch and the pull request of the build when the job knows none. A `PROBARA_BRANCH` that is not the one of the job is
  refused, not ignored.
  A `PROBARA_API_TOKEN`, an app token or an upload key of the project, is always used first.

  A job without a token and with the `snap` option sends only its screenshots, and its log says that the test results
  were left out; the pull request of a fork that reports with its `GITHUB_TOKEN` sends both. `probara snap upload`, `skip`, `finalize` and `wait` sign in the same way.

  The sign-in never follows a redirect, tries again after the `Retry-After` of a 429, and takes at most 30 seconds. A
  renewal that fails does not end an upload while its token still works.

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

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Save the screenshots of a run now and send them later, for pipelines that cache their tests, such as Turborepo and Nx.
  With `snapOutput` (`PROBARA_SNAP_OUTPUT`) a reporter writes them to a folder, without a token, and
  `probara snap upload <folder>...` sends all that the reporter would have. It takes several folders at once, and refuses a
  file that is missing or outside of the folder. Each build name and shard has its own folder: a run replaces its own and logs what another run left, and `probara snap upload`
  logs which builds it sends, from which run.

  `probaraSnap` and `probaraAriaSnapshot` of `@probara/playwright-reporter` work in a plain script too, with `output`.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`cc56f79`](https://github.com/cynch-me/probara-sdk/commit/cc56f79d064186db46ef0daa403791f9f4b43b73) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Works with Storybook 9.1.14 and later through its Vitest addon, and with Storybook 8.0 and later through
  `@storybook/test-runner` 0.17 or later.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`b6455d9`](https://github.com/cynch-me/probara-sdk/commit/b6455d9aec3bc6f5cb0126baa5abdd89c0db7369) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Visual tests of a Storybook without writing a test: a Vitest plugin for the Vitest addon of Storybook, and hooks
  and a reporter for `@storybook/test-runner`. Each story is captured after its play function, once in each of its
  `modes`, and sent to Probara Snap. The `probara` parameters of a story, a component or the preview say how. A story
  that fails sends its page as the failure of its test. `@probara/storybook/portable` captures the stories a test composes itself, and
  refuses one that did not run.

  The `viewport` parameter of Storybook 8 (`defaultViewport`, `defaultOrientation`) sizes the page of the test runner. A story
  that Jest retries is rendered again before its screenshot.

### Patch Changes

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Probara Snap sends as many commits of the git history as the API takes, and no longer a fixed number. A shallow clone is
  deepened in steps, up to 5,000 commits and for about a minute.
- Updated dependencies [[`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`a41bc87`](https://github.com/cynch-me/probara-sdk/commit/a41bc878655d9c7c76e8925f678511920c8be75a), [`b5119f2`](https://github.com/cynch-me/probara-sdk/commit/b5119f20609654e47f74a78193cdd6555cfc2586), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`5543cf4`](https://github.com/cynch-me/probara-sdk/commit/5543cf41c362b18ca203603cdd4f5f934a733fed), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`31497d2`](https://github.com/cynch-me/probara-sdk/commit/31497d27298654702d44192d1b15bbef5c65c33d), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`928ed83`](https://github.com/cynch-me/probara-sdk/commit/928ed83b1e9881e89d85f38d59f4176f883bb26d), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`3cfd30f`](https://github.com/cynch-me/probara-sdk/commit/3cfd30f8f406a69f4f6494ecfee5e99ed2ab7617), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`2e9ab5c`](https://github.com/cynch-me/probara-sdk/commit/2e9ab5cb70df2210180f92b95d9255a35e66ac0c), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`1ef3081`](https://github.com/cynch-me/probara-sdk/commit/1ef30818d0c08d0e61f0872111ccd4a2b2b8304a), [`0aecb49`](https://github.com/cynch-me/probara-sdk/commit/0aecb4980891cbe3b65a228094bfa5d316ad923f), [`46b7a6b`](https://github.com/cynch-me/probara-sdk/commit/46b7a6bdf138aab0b185dd4e57dead4db4e86130), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`2246373`](https://github.com/cynch-me/probara-sdk/commit/2246373f2fbeb951c615f9e3ea1525cb3994cf13)]:
  - @probara/core@0.12.0
  - @probara/vitest-reporter@0.6.0
