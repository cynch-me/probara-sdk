# @probara/cli

## 0.14.0

### Minor Changes

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`1cd21d6`](https://github.com/cynch-me/probara-sdk/commit/1cd21d603966dd4f12a7b91be11e4ddf58482238) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Each failed test of the summary (`summary.failedTests`, and the tests of `summary.quarantine`) has its
  `file`, from the root of the repository, and the `line` it begins at when the report has it: PHPUnit,
  GoogleTest, pytest's `xunit1` and Cucumber.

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

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`cd3db87`](https://github.com/cynch-me/probara-sdk/commit/cd3db87fc1a40ee121f34cffc4f7d374f19a7b8c) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The quarantine of one combination of parameters excuses that combination only, never a wider one, and a
  combination set to never quarantine always fails the job. Parameters that the case does not declare do not
  count.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`b71d335`](https://github.com/cynch-me/probara-sdk/commit/b71d335ec744af41c9fefe5003826d7255238a9c) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara run --repeat-command <command>` repeats the new tests of any tool that writes JUnit, when the
  project does so. The command runs one test: `{id}`, `{name}`, `{class}` and `{file}` stand for the test, and
  `{report}` for the JUnit file to write, such as `pytest "{id}" --junitxml={report}`. No shell reads the name
  of a test. `--repeat-exclude <pattern>` leaves tests out.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`fb23b94`](https://github.com/cynch-me/probara-sdk/commit/fb23b94c047a86660410d1783de6cc9febcc2f4a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Reports say which execution of the CI job made them (`source.machine`, `PROBARA_MACHINE`, read from the CI),
  so Probara never compares two legs of a matrix as attempts of one test. Name each leg with `variant`
  (`PROBARA_VARIANT`) to give its tests a history of their own.

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`cc2b7d5`](https://github.com/cynch-me/probara-sdk/commit/cc2b7d54bef3e61f191725f6ad655fc3f7a6e0a2) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara run -- <command>` runs a test command and exits 0 when it failed only because of tests
  quarantined in Probara. It reads the JUnit, Cucumber, Bazel or Xcode reports the command wrote; a stale,
  missing, empty or cut report, a failure outside the tests, a signal, or Probara out of reach keep the
  exit code of the command. The imports apply the same rules with `--fail-on-failed-tests`.

  New commands: `probara import bazel` (build event files, JSON or binary), `probara import xcresult`
  (Xcode result bundles, or the JSON of `xcresulttool`), `probara validate junit` and
  `probara validate bazel`, which also warn about a timestamp in the future or over an hour, 24 hours or
  30 days old. A JUnit test is dated by its own `timestamp`, else by that of its suite or of the report. New flags:
  `--quarantine`, `--variant`, `--codeowners`, `--machine`, `--repository`, `--commit-author`,
  `--pull-request-number`, `--pull-request-url`, `--workflow`, `--job`, `--job-url`, `--ci-run-id`, `--allow-empty`,
  `--summary-file` and, for the imports, `--test-exit-code`: the exit code of the test command, so that a
  crash its report does not show still fails the job.

  The summary of `--json` and `--summary-file` lists the failed tests in `summary.failedTests`, each with
  the `caseDisplayId` of its case and the `url` of its page.

  `--dry-run` now exits as quarantine says, in `probara run` and in the imports with
  `--fail-on-failed-tests`, and still sends nothing. The Probara reporters of a command under
  `probara run --dry-run` send nothing either.

  A test a report ran several times (Surefire, Playwright, gotestsum reruns) now has one result per
  attempt, instead of one with a note.

  The code owners of a test of Bazel without a file are those of the package of its target, and a test of
  `swift test` or of an Xcode result bundle is sent with the `.swift` file of the checkout that declares it.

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

- [#61](https://github.com/cynch-me/probara-sdk/pull/61) [`703a2ee`](https://github.com/cynch-me/probara-sdk/commit/703a2ee62218fbcfeeb2929114497de354d8a6d8) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A parent test of Go that failed by itself is a failure of its own although a subtest failed too, so the
  quarantine of the subtest no longer hides it.
- Updated dependencies [[`1cd21d6`](https://github.com/cynch-me/probara-sdk/commit/1cd21d603966dd4f12a7b91be11e4ddf58482238), [`49f29ed`](https://github.com/cynch-me/probara-sdk/commit/49f29ed49fab9d5b2eb3d8cbe886a63f0a73094c), [`2d85032`](https://github.com/cynch-me/probara-sdk/commit/2d85032164e2200aea6126953bcdc8591bbe7eba), [`118511b`](https://github.com/cynch-me/probara-sdk/commit/118511b69160b0e9144edfc1d2b5f31bbb5e9824), [`cd3db87`](https://github.com/cynch-me/probara-sdk/commit/cd3db87fc1a40ee121f34cffc4f7d374f19a7b8c), [`3b865c8`](https://github.com/cynch-me/probara-sdk/commit/3b865c8558158278dd94283ac93d56e9d149cc3f), [`fb23b94`](https://github.com/cynch-me/probara-sdk/commit/fb23b94c047a86660410d1783de6cc9febcc2f4a), [`fb23b94`](https://github.com/cynch-me/probara-sdk/commit/fb23b94c047a86660410d1783de6cc9febcc2f4a), [`3b865c8`](https://github.com/cynch-me/probara-sdk/commit/3b865c8558158278dd94283ac93d56e9d149cc3f)]:
  - @probara/core@0.11.0

## 0.13.1

### Patch Changes

- Updated dependencies [[`bdb8d9e`](https://github.com/cynch-me/probara-sdk/commit/bdb8d9effac4752fe42339edbf14310457525f50), [`37d7964`](https://github.com/cynch-me/probara-sdk/commit/37d79647c337847157c1d42115234ad57450391e), [`8206487`](https://github.com/cynch-me/probara-sdk/commit/82064877c0dea63a9e2ee07bfbdc9a0d2abbc01f)]:
  - @probara/vis-capture@0.9.0

## 0.13.0

### Minor Changes

- [#57](https://github.com/cynch-me/probara-sdk/pull/57) [`b367b41`](https://github.com/cynch-me/probara-sdk/commit/b367b4191880c589e5685114be80bf86d5f76f88) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara monitors run <slug> [options] -- <command...>` runs a cron job between an `in_progress` check-in and an `ok` or `error` one with its duration, and exits with the command's exit code. `--dsn` (`PROBARA_DSN`) names the project; `-e/--environment` (production unless given); `-s/--schedule` or `--interval`, with `--check-in-margin`, `--max-runtime`, `--timezone`, `--failure-issue-threshold` and `--recovery-threshold`, create or update the monitor.

## 0.12.0

### Minor Changes

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`f8d7094`](https://github.com/cynch-me/probara-sdk/commit/f8d70940a1bec56c5e06b82faf28670810746198) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara sourcemaps upload --bundle` sends the built files and their maps as artifact bundles (a zip with a manifest) for `--release` and the new `--dist`. Maps need no debug ID there: Probara matches them by release, dist and URL.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`b7d4b65`](https://github.com/cynch-me/probara-sdk/commit/b7d4b655ff863e16a7cd1161b878e74e81dc8fc9) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Add `probara releases new`, `releases finalize`, `releases archive` and `releases restore` to create a release before its events arrive, mark it released, and hide or bring it back in the release list.

### Patch Changes

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`13007fd`](https://github.com/cynch-me/probara-sdk/commit/13007fdc5bf836bfbd549da82384f7df1144d1df) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Feature flags and optional integrations. `addFeatureFlag` and `createOpenFeatureHook` list the last 100 evaluated flags in `contexts.flags`. New integrations: `extraErrorDataIntegration`, `rewriteFramesIntegration`, `zodErrorsIntegration` and `thirdPartyErrorFilterIntegration` in both SDKs, `contextLinesIntegration` for inline scripts in the browser, and `captureConsoleIntegration` in Node. The bundler plugins take an `applicationKey` that `thirdPartyErrorFilterIntegration` reads.

## 0.11.5

### Patch Changes

- Updated dependencies [[`ec7c286`](https://github.com/cynch-me/probara-sdk/commit/ec7c286f8a529314732c9300b96a1b313a710490)]:
  - @probara/vis-capture@0.8.0

## 0.11.4

### Patch Changes

- [#51](https://github.com/cynch-me/probara-sdk/pull/51) [`8c17ea6`](https://github.com/cynch-me/probara-sdk/commit/8c17ea613d7d83b0f3828a32e87571a46e090d65) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara sourcemaps inject` keeps the debug ID a bundler already wrote (ECMA-426, as `ng build` from
  `@angular/build` 22 does) and adds the snippet that hands it to the Probara error monitoring SDK, instead
  of skipping the file. `probara sourcemaps upload` reads the debug ID from `debugId` in a map as well as
  `debug_id`.

- [#51](https://github.com/cynch-me/probara-sdk/pull/51) [`ddf13f9`](https://github.com/cynch-me/probara-sdk/commit/ddf13f9903af7206b64286412b1caeeeac10ece4) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The Vis commands no longer say an app token can only report results: they say an app token cannot use them.

## 0.11.3

### Patch Changes

- Updated dependencies [[`9b81373`](https://github.com/cynch-me/probara-sdk/commit/9b8137328262b8cfe1b4b691b9bf6222a4ac59f1)]:
  - @probara/vis-capture@0.7.0

## 0.11.2

### Patch Changes

- Updated dependencies [[`1d38120`](https://github.com/cynch-me/probara-sdk/commit/1d38120efb4f751999ea6d89778253ace002bf93)]:
  - @probara/vis-capture@0.6.1

## 0.11.1

### Patch Changes

- Updated dependencies [[`acc7102`](https://github.com/cynch-me/probara-sdk/commit/acc710214547017b51549095c760eaef92f990c3)]:
  - @probara/vis-capture@0.6.0

## 0.11.0

### Minor Changes

- [#41](https://github.com/cynch-me/probara-sdk/pull/41) [`002031e`](https://github.com/cynch-me/probara-sdk/commit/002031e34fb3fcf483de287a3311a02403868af7) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara releases deploys <version> new -e <environment>` records a deploy of a release, which resolves the issues marked "Resolve on the next deploy" that were seen in that environment and logs them. `--name`, `--url`, `--started` and `--finished` (an ISO 8601 time with its offset, or unix seconds) describe the deploy; with `--dry-run`, `--json` and retries on 408, 429 and 5xx.

- [#41](https://github.com/cynch-me/probara-sdk/pull/41) [`6a88ff2`](https://github.com/cynch-me/probara-sdk/commit/6a88ff22a8fe9bfbc74d030456840bacb407d91c) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara releases gate <version>` checks a release against the gate of its project: it prints each criterion (crash-free users and sessions, new issues, unresolved high-priority issues, the pass rate of the linked test runs) with its status and reason, and exits 0 when the release passes, 1 when a criterion fails and 2 when Probara refuses the evaluation or cannot be reached. `-e, --environment` and `--period` narrow the crash-free rates it evaluates; with `--json` and retries on 408, 429 and 5xx.

### Patch Changes

- Updated dependencies [[`4062e1e`](https://github.com/cynch-me/probara-sdk/commit/4062e1eaa45c09709ea0b526bcd00c794803fd4b)]:
  - @probara/core@0.10.0

## 0.10.0

### Minor Changes

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`ea085a2`](https://github.com/cynch-me/probara-sdk/commit/ea085a20e81ccf138d24686ec4b3e8f25023b836) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara releases set-commits` tells Probara which commits a release contains, so an issue shows its suspect commits and a commit that says "fixes ERR-<n>" resolves it. `--auto` sends the HEAD of the GitHub repository of the origin remote, `--commit <owner/name>@[<previous>..]<sha>` names repositories and commits, and `--local` sends the commits of the local git log with their authors, times and files; with `--dry-run`, `--json` and retries on 408, 429 and 5xx.

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`4e2d374`](https://github.com/cynch-me/probara-sdk/commit/4e2d37445e5a795a003165a1c549f25f5785435e) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara sourcemaps inject` gives built JavaScript files and their source maps a debug ID: a snippet that registers it at runtime, a `//# debugId=` comment and `"debug_id"` in the map, whose mappings shift with the snippet. Running it again changes nothing. `probara sourcemaps upload` sends the maps with a debug ID to the error monitoring of a project for a release, gzipped, with retries on 429 and 5xx; both take `--dry-run`.

### Patch Changes

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`f1c518b`](https://github.com/cynch-me/probara-sdk/commit/f1c518b4fad8ee15d03881933bb04bffdd9744f5) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New `@probara/vite-plugin`, `@probara/webpack-plugin`, `@probara/esbuild-plugin` and `@probara/rollup-plugin`: after each build they give every emitted JavaScript file with a source map a debug ID and the release (`globalThis.PROBARA_RELEASE`), and upload those maps to Probara error monitoring for the release, with the same debug IDs and variables as `probara sourcemaps inject` and `upload` (`PROBARA_API_TOKEN`, `PROBARA_PROJECT`, `PROBARA_BASE_URL`, plus `PROBARA_RELEASE`). Without a token, a project or a release they warn, still inject, and the build succeeds. `sourcemaps.filesToDeleteAfterUpload` deletes the maps after the upload; the Vite plugin turns hidden source maps on when `build.sourcemap` is not set, and deletes them after the upload. The CLI docs show the Angular CLI flow: `ng build`, then `probara sourcemaps inject` and `upload`.
- Updated dependencies [[`740baeb`](https://github.com/cynch-me/probara-sdk/commit/740baeb7d1a466650ba4ad837048467cf6a3f791), [`2acc72a`](https://github.com/cynch-me/probara-sdk/commit/2acc72aa1d1cfe6e23b4bc474171b7c8772138e3), [`8d12fbf`](https://github.com/cynch-me/probara-sdk/commit/8d12fbfd80fa7877cb8146ddebbfa52bcef0c842)]:
  - @probara/vis-capture@0.5.0

## 0.9.2

### Patch Changes

- Updated dependencies [[`62c36c3`](https://github.com/cynch-me/probara-sdk/commit/62c36c39eb178e256670bd10feba9e966f3bbbcb), [`ed77755`](https://github.com/cynch-me/probara-sdk/commit/ed77755f5e91d8471d8586f58eed1193d0c09205)]:
  - @probara/vis-capture@0.4.0

## 0.9.1

### Patch Changes

- Updated dependencies [[`8e11ce4`](https://github.com/cynch-me/probara-sdk/commit/8e11ce485d78532abbf5404f87f876be39564211), [`05a7b0c`](https://github.com/cynch-me/probara-sdk/commit/05a7b0cdaaef5d8345f5e3d086ecb1f154d09b72), [`7b95bf2`](https://github.com/cynch-me/probara-sdk/commit/7b95bf2d4828bba777dd591b864e69a726732765), [`668f113`](https://github.com/cynch-me/probara-sdk/commit/668f1138c0dfa70d5f2dbd82239d5090d0569396)]:
  - @probara/vis-capture@0.3.0

## 0.9.0

### Minor Changes

- [#31](https://github.com/cynch-me/probara-sdk/pull/31) [`c332c72`](https://github.com/cynch-me/probara-sdk/commit/c332c72fb6476bca8eaf1c091767d5fe71e7af39) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara snap finalize` completes the Probara Snap build the machines of a Cypress run sent with
  `snap: true`, which join it without a total. A `--shard` run of Playwright or Vitest needs none. It names the build by the project, the build
  name (`--build-name`, `PROBARA_SNAP_BUILD_NAME`) and the nonce (`--nonce`, `PROBARA_SNAP_NONCE`,
  else what the CI gives), as the Cypress reporter does. Exit codes: 0 finalized, 1 when Probara refused or
  could not be reached, 2 on a usage error.

- [#31](https://github.com/cynch-me/probara-sdk/pull/31) [`f13d525`](https://github.com/cynch-me/probara-sdk/commit/f13d52564e47799ef8de85137c31631d092eaad4) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara snap upload <dir>` sends every `.png` file under a directory, in its folders too, as the
  screenshots of one Probara Snap build, each named by its path from the directory without `.png`
  (`checkout/cart.png` is `checkout/cart`). `--browser`, `--viewport WxH` and `--color-mode` apply
  to them all; `--build-name`, `--nonce`, `--shard <index>/<total>`, `--parallel` and
  `--run-ulid` name the build as a reporter does. Exit codes: 0 sent, 1 when a `.png` file is not a PNG
  or Probara refused, 2 on a usage error (no directory, one that is missing or holds no `.png`, or no
  full commit or branch known).
  The commands docs show how to capture the stories of a Storybook and send them this way.

- [#31](https://github.com/cynch-me/probara-sdk/pull/31) [`f13d525`](https://github.com/cynch-me/probara-sdk/commit/f13d52564e47799ef8de85137c31631d092eaad4) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara snap wait` waits until Probara has compared a Snap build, for a CI without the GitHub
  status Probara posts. It finds the build by `--build <ulid>`, else by the build name and the nonce
  (`--build-name`, `--nonce`, their `PROBARA_SNAP_*` variables, else what the CI gives), else by the
  commit the CI builds, and reads it every 5 seconds until it is complete, ends with an error or
  expires, or `--max-wait` seconds pass (15 minutes by default). Exit codes: 0 complete, 1 when the
  build ended with an error or expired, the wait timed out or Probara refused, 2 on a usage error,
  and 4 with `--fail-on-changes` when the build has changes its review did not accept (a reference build
  needs no review: only a rejected one exits 4). `--json`
  prints the build.

  In core, `waitForSnapBuild(options)` is that wait, with `sleep` and `now` as its clock, and the
  client gains `listSnapBuilds` (newest first, by name, branch, commit, nonce or run).

### Patch Changes

- [#31](https://github.com/cynch-me/probara-sdk/pull/31) [`b3bc1b3`](https://github.com/cynch-me/probara-sdk/commit/b3bc1b33c048d46542baee40cd603be2e0501e95) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Follow the published API again. `listRunCaseKeys` reads the parameters of a case as the server
  lists them, by name and value, and still answers them as a record (`{ browser: 'chromium' }`):
  they were dropped before. The CLI docs no longer list the `case_archived` reason: a result that
  matches an archived case restores the case and is recorded.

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

## 0.8.2

### Patch Changes

- [`d511674`](https://github.com/cynch-me/probara-sdk/commit/d51167445076bea25e713541b878ed1265f212a5) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara vis record` no longer misses a Ctrl+C (or SIGTERM) that comes while it injects the capture
  script into the page: the recording ends and is uploaded, as with a signal a moment later. Before,
  that signal was lost and the recording went on until the page closed or the next signal.

## 0.8.1

### Patch Changes

- Updated dependencies [[`f7c0004`](https://github.com/cynch-me/probara-sdk/commit/f7c00042ae7ccbd4d0177435f4cd74f2aac12439)]:
  - @probara/vis-capture@0.2.0

## 0.8.0

### Minor Changes

- [#18](https://github.com/cynch-me/probara-sdk/pull/18) [`f59373a`](https://github.com/cynch-me/probara-sdk/commit/f59373afc9f54d1aea9398ca95d95bbab10414a0) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New `probara vis` commands: `list`, `get`, `create`, `update` and `delete`. `vis create <file>`
  uploads a video (MP4 or WebM, in 8 MiB parts) or an image (PNG, JPEG or WebP) as a Vis, and
  `--playwright-trace <trace.zip>` attaches the console, the network and the user actions of a
  Playwright trace, with secrets redacted before anything is sent. The core client gains the Vis
  endpoints these commands call. The Vis commands need a personal API token.

- [#18](https://github.com/cynch-me/probara-sdk/pull/18) [`06c987a`](https://github.com/cynch-me/probara-sdk/commit/06c987af3f5379595fb841a5ed5903ddf1153061) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `probara vis record` reads the plan's longest recording from Probara before the recording starts
  and stops there, saying so with the plan's limit; `--duration` cannot go past it, and a plan
  without a limit records until it is stopped. When the limit cannot be read, the recording keeps
  its 60 minutes as before; the command waits at most 3 seconds for it, and Ctrl+C while it waits
  ends the command before anything is recorded or created. The core client reads the organization's Vis settings with the plan's
  limits: `getVisSettings()` (`GET /api/v1/vis-settings`), with the `VisSettings` and
  `VisPlanLimits` types and `VIS_UNLIMITED`.

- [#18](https://github.com/cynch-me/probara-sdk/pull/18) [`79a07d1`](https://github.com/cynch-me/probara-sdk/commit/79a07d1558a489bba12c7c5f571716dfdc4751b6) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New `probara vis record --cdp <endpoint>`: attaches over the Chrome DevTools Protocol to a browser an
  agent or a test runner drives, injects the capture engine of `@probara/vis-capture` into the page
  (`--target` picks it among several) and into every document it navigates to, and records the DOM
  replay with the console, the network requests and the user actions until a signal, `--duration`,
  the page closing or 60 minutes. The recording becomes a Vis of kind `replay`, with its environment,
  uploaded the way `vis create` uploads, with secrets redacted in the page and again before it is
  sent; its length never exceeds the limit, and when the plan allows less the Vis keeps the recording
  up to the plan limit. Nothing is created when nothing was captured.

- [#18](https://github.com/cynch-me/probara-sdk/pull/18) [`2c62754`](https://github.com/cynch-me/probara-sdk/commit/2c627546e9dd8f391c6e7686893992c7d56c2c0b) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New `probara vis recording-links list|get|create|update|revoke|delete`: manages the recording links
  of the organization, URLs anyone records their screen with, no account needed, whose recordings
  arrive as Vises. `create` takes the title, folder and reference of the Vises the link receives,
  `--one-time`, `--expires` and `--[no-]microphone`, and prints the ULID and the URL of the link;
  `revoke` and `delete` ask for a confirmation unless `--yes` is given. The core client gains the
  recording link endpoints these commands call (`listVisRecordingLinks`, `getVisRecordingLink`,
  `createVisRecordingLink`, `updateVisRecordingLink`, `revokeVisRecordingLink`,
  `deleteVisRecordingLink`) and their types.

### Patch Changes

- [#18](https://github.com/cynch-me/probara-sdk/pull/18) [`06c987a`](https://github.com/cynch-me/probara-sdk/commit/06c987af3f5379595fb841a5ed5903ddf1153061) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A second Ctrl+C during the upload of `probara vis record` no longer retries anything: the requests
  in flight end at once, the pending Vis gets one deletion attempt, and one line says whether it was
  deleted or left for Probara to delete seven days after its creation.
- Updated dependencies [[`f59373a`](https://github.com/cynch-me/probara-sdk/commit/f59373afc9f54d1aea9398ca95d95bbab10414a0), [`06c987a`](https://github.com/cynch-me/probara-sdk/commit/06c987af3f5379595fb841a5ed5903ddf1153061), [`2c62754`](https://github.com/cynch-me/probara-sdk/commit/2c627546e9dd8f391c6e7686893992c7d56c2c0b), [`b2fc7ff`](https://github.com/cynch-me/probara-sdk/commit/b2fc7ff150dbe217043bee98363930b48c5225ff), [`04b4718`](https://github.com/cynch-me/probara-sdk/commit/04b4718c80e2d87ff7417148792e96ad0eb76e39), [`cd981b6`](https://github.com/cynch-me/probara-sdk/commit/cd981b6ab9f3be7d38a7c4475a2a976f6f594490)]:
  - @probara/core@0.8.0
  - @probara/vis-capture@0.1.0

## 0.7.1

### Patch Changes

- [#16](https://github.com/cynch-me/probara-sdk/pull/16) [`462fc2c`](https://github.com/cynch-me/probara-sdk/commit/462fc2c8a3a8b758475f1fae608dc924ec5ad779) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Published from GitHub Actions with npm provenance, so npm shows the commit and workflow that built each version.
- Updated dependencies [[`462fc2c`](https://github.com/cynch-me/probara-sdk/commit/462fc2c8a3a8b758475f1fae608dc924ec5ad779)]:
  - @probara/core@0.7.1

## 0.7.0

### Changed

- **Breaking, needs an action:** a Playwright test's automation key no longer ends with its project
  (`[project=chromium]`). The projects of a test share one key and one case, and the project is sent
  as the `project` parameter of each result; the Playwright JUnit dialect changes the same way. A test
  imported before this version is not matched by the next import, which creates a new case
  ([upgrading](docs/upgrade.md#070-the-parameters-are-not-part-of-the-key)).

### Added

- The Playwright JUnit dialect's project is sent as a context parameter, listed in `contextParameters`:
  shown on the result, never a parameter of a case a report creates. It needs a server that accepts
  `contextParameters`, released together with the parameterized test cases server change.

## 0.6.0

### Added

- `probara run close` without a run ULID, in GitHub Actions, closes the run the jobs of its
  workflow run reported into: run it in a final job with `needs` and `if: always()`
  ([GitHub Actions](docs/ci/github-actions.md#parallel-jobs-one-run)).
  A run that is already closed (409 `ci_run_closed`) exits 0.
- In GitHub Actions the run's source names the workflow run (`provider`, `repository`, `ciRunId`,
  `ciRunAttempt`) along with the commit author, pull request, workflow and job, so every job that
  imports without a run ULID goes into one run.
- An import after the run of its workflow run was closed (409 `ci_run_closed`) exits 1 and says
  why.
- Parallel GitHub Actions jobs share the run of their workflow run by leaving it open with
  `--no-close-run` (or `PROBARA_CLOSE_RUN=false`); `--close-run` keeps its default, so a single job
  still closes its run.

### Changed

- With `provider: github_actions`, a commit that is not a 7 to 40 character hex SHA is left out
  with a warning.

## 0.5.0

### Changed

- The Cucumber docs point cucumber-js users at `@probara/cucumber-reporter`, which reports at the end of
  the run, with its attachments. `import cucumber` stays for Cucumber-JVM, playwright-bdd and other tools that
  write Cucumber JSON.
- The Cucumber step status and scenario rollup helpers, and the Gherkin step helpers, moved to
  `@probara/core`, which the formatter shares. The CLI behaves as before.

### Added

- `probara sync gherkin <globs...>` syncs the scenarios of `.feature` files with the synced cases of
  a project. The files are parsed with the official Gherkin parser; each scenario is keyed
  `<path> > <Feature> > <Scenario>`. A sync touches only the cases under its arguments, so each folder
  can have its own job, and `--dry-run` shows the outcome first. `--file-url`, `--suite-ulid`,
  `--root-dir` and `--json` complete it. A link to each scenario comes from `--file-url` or from the
  CI (GitHub Actions, GitLab CI, Bitbucket Pipelines, Azure Pipelines). See [Gherkin](docs/gherkin.md).
- `probara import cucumber <file.json...>` imports Cucumber JSON reports (cucumber-js, Cucumber-JVM,
  Reqnroll, playwright-bdd) as the results of their scenarios. Each step keeps its keyword, and each
  row of a Scenario Outline keeps its values as parameters. Each scenario is keyed as the sync keys it,
  from its feature file when that is there. It takes the options of `import junit`, and
  `--fail-on-failed-tests` exits 3 for a failed scenario. See
  [Results](docs/gherkin.md#results-probara-import-cucumber).

### Changed

- The help of `--dry-run` says what a dry run does for each command: it shows what a real run would
  do and writes nothing, and `probara sync gherkin --dry-run` needs the token and the project.

## 0.4.0

### Added

- The `vitest` dialect of `probara import junit` (`--dialect vitest`), detected per file in the
  reports of Vitest's built-in junit reporter (`vitest run --reporter=junit`), for Vitest 3.2, 4.1
  and 5.0. A test is keyed by its file and its title path: its describes and its title, split on
  `>` with a space on each side ([Vitest](docs/junit.md#vitest)). A report is read as `vitest` only
  when its root is named `vitest tests`, so no other tool's file changes its keys. Vitest 5's
  unhandled errors are not tests: the import leaves them out and prints one warning per file, and
  `--fail-on-failed-tests` exits 3 when it left any out.

## 0.3.0

### Added

- The `cypress-junit` dialect of `probara import junit` (`--dialect cypress-junit`), detected per
  file in the reports Cypress's built-in `junit` reporter and
  [cypress-junit](https://www.npmjs.com/package/cypress-junit) write: the spec
  path and the full title of each test, one title segment, so the keys match the ones
  `@probara/cypress-reporter` reports with
  ([Cypress](docs/junit.md#cypress)). A report is read as `cypress-junit` only when every mark of
  that writer is there (a `Mocha Tests` root, one testsuite naming a `cypress/` or `*.cy.*` spec, and
  a classname every name ends with), so no other tool's file changes its keys.

## 0.2.0

One change needs an action before you upgrade: a project code must now be written as in Probara,
in capitals (`SHOP`, not `shop`). See **Changed**.

### Changed

- **Breaking, needs an action:** a project code (`--project`, `PROBARA_PROJECT`, the `project` of
  a results file) must be a capital letter, then capital letters or digits, as in Probara: any
  other value, such as `shop`, is an error (exit 2) before any request, in a dry run too. Write
  the code as Probara shows it.

### Added

- `--assign-failed-to <email>` (`PROBARA_ASSIGN_FAILED_TO`, both imports) asks every report to
  assign each run case it leaves failed and without an assignee to one of up to 20 members, in
  turn; Probara's warning about emails that match no member is logged. A results file keeps the
  emails ([assigning failed results](docs/configuration.md#assigning-failed-results)).
- `probara import results` sends the links of each result a reporter kept in the file (an issue,
  a TMS page, a build log).
- `--status-mapping <from=to>` (`PROBARA_STATUS_MAPPING`) sends the results of one status with
  another, and `--status-filter <status>` (`PROBARA_STATUS_FILTER`) sends no result with that
  status, after the mapping. A dry run shows the mapped statuses and marks the filtered entries;
  the test counts and `--fail-on-failed-tests` still follow the JUnit outcomes
  ([status mapping and filter](docs/configuration.md#status-mapping-and-filter)).
- The `--json` summary counts the results the status filter left out in `filtered`, and the
  `--dry-run --json` document lists them in `filtered`.
- `--run-description <text>`, `--environment <name>`, `--milestone <ref>`, `--plan <ref>` and
  `--configuration-value <pair>` (`PROBARA_RUN_DESCRIPTION`, `PROBARA_ENVIRONMENT`,
  `PROBARA_MILESTONE`, `PROBARA_PLAN`, `PROBARA_CONFIGURATIONS=Browser=Chrome,OS=Linux`) describe
  a new run by name, which an app token can use; a name and a ULID for the same reference is an
  error (exit 2) ([options of a new run](docs/configuration.md#options-of-a-new-run)).
- The `--json` summary lists what Probara skipped without failing a report in `warnings`.
- `--projects <code>` (`PROBARA_PROJECTS`) sends the results linked to cases of other projects,
  each into a run of its project, and `--run-ulids <code=ulid>` (`PROBARA_RUN_ULIDS`) names the run
  to reuse in each one. A result linked to a project that is not listed is not sent, with one
  warning per project; ids of the listed projects link from test names too. The description and
  the environment by name go with every new run, while `--milestone`, `--plan`,
  `--configuration-value` and the ULID forms only apply to the project's run
  ([several projects](docs/linking.md#cases-of-several-projects)).
- `probara import junit --results-file <path>` (`PROBARA_RESULTS_FILE`) writes the results it could
  not send to a JSON file, or every result with reporting off. A file already there is never
  touched: the results go to its first free sibling (`<name>-2.json`, ...). Every write is atomic.
- `probara import results <paths...>` sends results files (paths or quoted globs, such as
  `'probara-results*.json'`), written by an import or a reporter such as
  `@probara/playwright-reporter`, each into the runs it names; flags, then variables, win over
  each file. Every file is checked before anything is sent (an empty file a glob matches is
  skipped with a warning). It consumes each file on its own: it deletes it (and its
  `<name>-attachments` folder) once every result in it was sent, and rewrites it atomically with
  only the results still unsent otherwise, so importing whatever is there never sends a result
  twice. No file matching exits 0; `--dry-run` and `PROBARA_ENABLED=false` leave
  every file as it is ([`import results`](docs/commands.md#probara-import-results)).
  The files stored in the `<name>-attachments/` folder are referenced relative to the file, so a
  results file and its folder moved elsewhere (a CI artifact another job downloads) still upload
  their attachments; other files keep their absolute paths. A results file is trusted input: its
  attachments are uploaded from the paths it names, so import only the files your own jobs wrote.
  An attachment whose relative path leads outside the folder of the file is left out with a
  warning; absolute paths are kept.

## 0.1.0

The first version of the CLI, and the first one published on npm.

### Added

- `probara import junit <paths...>` imports JUnit XML files into one Probara run. Paths are files,
  directories (every `*.xml` beneath them) or globs; every file is parsed before anything is sent,
  so one invalid file sends nothing ([commands](docs/commands.md)).
- JUnit dialects for Jest (jest-junit), pytest, Playwright, Maven Surefire and gotestsum, detected
  per file, plus a generic dialect for any other JUnit writer; `--dialect` overrides the detection
  ([JUnit mapping](docs/junit.md)).
- Linking by `probara_case` properties and by case ids (`SHOP-12`, `SHOP_12`) in test names. Ids
  are removed from titles and automation keys, so adding one never changes a key; a test with
  several ids fans out to one result per case ([linking](docs/linking.md)).
- Automation keys built by `@probara/core` (automation key v1), so the same test lands on the same
  case on every import; `--no-create-missing-cases` only links to existing cases.
- Statuses from `<failure>`, `<error>` (`--error-status blocked` records errors as blocked) and
  `<skipped>`; flaky and rerun attempts (Surefire, Playwright `includeRetries`) summarized in the
  notes; durations and execution times, with jest-junit's UTC timestamps read as UTC.
- Attachments from `[[ATTACHMENT|path]]` lines and `probara_attachment` properties, resolved next
  to the report; `--attach-output` attaches each testcase's output as text files;
  `--no-attachments` turns uploads off ([attachments](docs/attachments.md)).
- `probara run create` and `probara run close` for sharded CI: create one run, report into it from
  every shard with `PROBARA_RUN_ULID`, then close it ([sharded runs](docs/ci/sharding.md)).
- Configuration from flags and `PROBARA_*` variables, over CI detection (GitHub Actions, GitLab CI,
  CircleCI, Azure Pipelines, Jenkins, Bitbucket Pipelines, Buildkite), over defaults. The token is
  only read from `PROBARA_API_TOKEN`: there is no `--token` flag ([configuration](docs/configuration.md)).
- Exit codes: 0 reported, 1 reporting failed, 2 usage or input error, 3 failed tests with
  `--fail-on-failed-tests` ([exit codes](docs/exit-codes.md)).
- `--dry-run` prints what would be sent without a token; `--json` prints a summary on stdout;
  `--debug` logs every request. Logs go to stderr, and the token is redacted from every output
  ([debugging](docs/debugging.md)).
- Retries with backoff and `Retry-After`, per-attempt timeouts and idempotency keys from
  `@probara/core` ([network](docs/network.md)).
- The docs say where the token comes from: an app token, created from the **JUnit XML** card in
  **Integrations**, is the credential for CI. Reporting from CI needs a paid plan, and a 403 on
  the free plan is explained ([get a token](docs/configuration.md#get-a-token)).

### Fixed

- `probara run create` failed against Probara with 422 `validation_failed`, because the run it
  created had no cases. It now creates an empty automated run (`automated: true`), which needs a
  Probara version that accepts automated runs
  ([`run create`](docs/commands.md#probara-run-create)).
