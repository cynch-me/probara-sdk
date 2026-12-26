# @probara/jest-reporter

## 0.6.0

### Minor Changes

- [#65](https://github.com/cynch-me/probara-sdk/pull/65) [`bd2c0bc`](https://github.com/cynch-me/probara-sdk/commit/bd2c0bc7397db16ada68a888a2b9faae37b4ba6e) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Send the result statuses of your organization. `statusMapping` and `statusFilter` take the slug of any status, and a key of the mapping can be the framework's own name of one (`timedOut=environment`). A test sets its own status with `probara.status('known_issue')`, a `probara_status` annotation or property, or a `@probara_status:known_issue` tag. A slug your organization does not have is sent as the original status, with a warning.

  In TypeScript, `ResultStatus` gains `invalid`, and the status of a report entry, the values of `StatusMapping` and the status `applyStatusRules` returns are now a `string`: code that lists the four statuses one by one has to take any other too. A results file that maps to a custom status needs this version of `@probara/cli` to import it.

### Patch Changes

- Updated dependencies [[`bd2c0bc`](https://github.com/cynch-me/probara-sdk/commit/bd2c0bc7397db16ada68a888a2b9faae37b4ba6e)]:
  - @probara/core@0.13.0

## 0.5.0

### Minor Changes

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`b5119f2`](https://github.com/cynch-me/probara-sdk/commit/b5119f20609654e47f74a78193cdd6555cfc2586) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The commit of a SHA-256 repository, of 64 characters, is sent with a run from GitHub Actions. It was left out with a warning.

### Patch Changes

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`a41bc87`](https://github.com/cynch-me/probara-sdk/commit/a41bc878655d9c7c76e8925f678511920c8be75a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Only the pull request of a fork exchanges its `GITHUB_TOKEN` to report. A pull request of the repository itself without
  `PROBARA_API_TOKEN` did it too, and was told that Probara refuses its fork. The message now says that such a job can
  have the secret.

- [#63](https://github.com/cynch-me/probara-sdk/pull/63) [`3cfd30f`](https://github.com/cynch-me/probara-sdk/commit/3cfd30f8f406a69f4f6494ecfee5e99ed2ab7617) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A Snap capture of an element that is missing or shows nothing waits for it up to `timeout`, then fails with its selector
  instead of sending an empty image. An element without a box of its own is captured as far as its content shows, and a story with
  its portals and its absolute content. `timeout` over 4 seconds now works in `cy.probaraSnap`. In a story, `element` is looked for in the story first and never matches what Storybook hides in
  the page.

  The packages no longer ship source maps that point to files they do not have, which Vite warned about.
  `probara snap finalize` counts every screenshot the machines sent, ARIA snapshots included.

- Updated dependencies [[`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`a41bc87`](https://github.com/cynch-me/probara-sdk/commit/a41bc878655d9c7c76e8925f678511920c8be75a), [`b5119f2`](https://github.com/cynch-me/probara-sdk/commit/b5119f20609654e47f74a78193cdd6555cfc2586), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`5543cf4`](https://github.com/cynch-me/probara-sdk/commit/5543cf41c362b18ca203603cdd4f5f934a733fed), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`31497d2`](https://github.com/cynch-me/probara-sdk/commit/31497d27298654702d44192d1b15bbef5c65c33d), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`928ed83`](https://github.com/cynch-me/probara-sdk/commit/928ed83b1e9881e89d85f38d59f4176f883bb26d), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`3cfd30f`](https://github.com/cynch-me/probara-sdk/commit/3cfd30f8f406a69f4f6494ecfee5e99ed2ab7617), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`2e9ab5c`](https://github.com/cynch-me/probara-sdk/commit/2e9ab5cb70df2210180f92b95d9255a35e66ac0c), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`67766b5`](https://github.com/cynch-me/probara-sdk/commit/67766b5efa9eee0618adf635ed439f0323831bab), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183), [`689df48`](https://github.com/cynch-me/probara-sdk/commit/689df489b2162b207f6e03aba4aa04d4b80aefef), [`1ef3081`](https://github.com/cynch-me/probara-sdk/commit/1ef30818d0c08d0e61f0872111ccd4a2b2b8304a), [`0aecb49`](https://github.com/cynch-me/probara-sdk/commit/0aecb4980891cbe3b65a228094bfa5d316ad923f), [`46b7a6b`](https://github.com/cynch-me/probara-sdk/commit/46b7a6bdf138aab0b185dd4e57dead4db4e86130), [`c1fff16`](https://github.com/cynch-me/probara-sdk/commit/c1fff16b00ab620c34ca2284c4908dac661e6183)]:
  - @probara/core@0.12.0

## 0.4.0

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

## 0.3.4

### Patch Changes

- Updated dependencies [[`4062e1e`](https://github.com/cynch-me/probara-sdk/commit/4062e1eaa45c09709ea0b526bcd00c794803fd4b)]:
  - @probara/core@0.10.0

## 0.3.3

### Patch Changes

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

- Docs: the rows of `test.each` are told apart by their titles. To keep the rows of one test as one
  case, give them one title and declare each row's values with `probara.parameters()`.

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

- A Jest reporter, `reporters: ['default', ['@probara/jest-reporter', { projectId: 'SHOP' }]]` in
  a CommonJS or ES module Jest config, that sends every test result of a run to one Probara run,
  closed at the end, configured by its options and `PROBARA_*` variables, options first
  ([configuration](docs/configuration.md)). Requires Node.js 22.12 and Jest 29.6 or later; the
  package is CommonJS, as Jest loads reporters and test-side modules with `require`.
- The automation keys `probara import junit` gives jest-junit's report written with
  `JEST_JUNIT_ADD_FILE_ATTRIBUTE=true`, so a project can switch from the JUnit import without
  losing a case; `keyIncludesFile: false` (`PROBARA_KEY_INCLUDES_FILE`) gives the keys of reports
  without the file attribute ([same cases as the JUnit import](README.md#same-cases-as-the-junit-import)).
  Names follow jest-junit's default templates to the letter: `test.each` rows, `$` patterns of a
  title, `{displayName}` filled with the Jest project's name
  ([migrating from the JUnit import](docs/migrating-from-junit.md)).
- One result per attempt, `jest.retryTimes` retries included, with Jest's verdict: `test.failing`
  honored, `test.skip` and skipped describes as skipped, `test.todo` as skipped with the note
  `Todo`, errors in the notes without terminal colors, the start time and duration of each
  attempt. A test file whose `afterAll` hook throws gets the extra failed result jest-junit writes;
  a test file Jest cannot run is named in one warning.
- Linking by case ids in titles and describes (`SHOP-12 adds an item`) and `probara.id()`; a test
  linked to several cases is sent once per case ([linking](docs/linking.md)).
- `probara.*` helpers, imported from `@probara/jest-reporter`, that work in every Jest worker, in
  band, and in `node` and `jsdom` environments: `id`, `title`, `suite`, `comment`, `ignore`,
  `tags`, `fields`, `parameters`, `attach` (a file or a body, copied when called; a body without
  a `contentType` typed from its name's extension), `step(title, body?, { expected, data })`
  (nested, with status, duration, error and the files attached inside), `link(url, name?)` and
  `issue(id)`, `test.concurrent` tests and watch mode included ([metadata](docs/metadata.md),
  [steps](docs/steps.md), [attachments](docs/attachments.md), [links](docs/links.md)). A call
  outside a running test, or one Probara cannot use, is left out with a warning; nothing throws
  into a test. What the helpers said about two tests of one file with the same full name, or
  about a file two Jest projects run at the same moment, is left out with a warning rather than
  given to the wrong test.
- `issueUrlTemplate` (`PROBARA_ISSUE_URL_TEMPLATE`): the URL each `probara.issue(id)` becomes.
- The setup file `@probara/jest-reporter/setup` (`setupFilesAfterEnv`), for `captureOutput`
  (`PROBARA_CAPTURE_OUTPUT`), each attempt's console output as `stdout.log` and `stderr.log`, and
  `runCasesOnly` (`PROBARA_RUN_CASES_ONLY`), which runs only the tests of the cases of the run
  `PROBARA_RUN_ULID` names and reports into it, with Jest's hooks from `@jest/globals` when globals
  are not injected; when it cannot select, every test runs and is reported, with a warning
  ([run selection](docs/run-selection.md)).
- `assignFailedTo` (`PROBARA_ASSIGN_FAILED_TO`) asks every report to assign each run case it
  leaves failed and without an assignee to one of the listed members, in turn
  ([assign failed results](docs/assign-failed.md)).
- Runs by name: environment, milestone, test plan, configurations, description and tags, and the
  CI source; one run for every shard of a sharded job with `probara run create` and
  `PROBARA_RUN_ULID` ([sharding](docs/ci/sharding.md)); several Probara projects with `projects`
  and `run.ulids`, and Jest `projects`, which add nothing to the keys
  ([Jest and Probara projects](docs/projects.md)); one run per `--watch` session, never closed by
  the reporter: a re-run its run refuses (closed or deleted in Probara) goes into a new run at once,
  or stays in the results file ([watch mode](docs/watch.md)).
- A results file (`resultsFile`) for what could not be sent, or every result with reporting off,
  with the attached files next to it in `<name>-attachments/`, sent later by
  `probara import results 'probara-results*.json'` ([results file](docs/results-file.md)). A
  results file is trusted input: its attachments are uploaded from the paths it names, so import
  only the files your own jobs wrote. The import leaves out, with a warning, an attachment whose
  relative path leads outside the folder of the file; absolute paths are kept.
- The reporter never throws into Jest and never changes its exit code; reporting problems are
  logged on stderr, never with the token ([troubleshooting](docs/troubleshooting.md)).
- Documentation for every feature, each example run against the real reporter in a real Jest by the
  docs tests: CI guides for GitHub Actions, GitLab CI, Jenkins, CircleCI, Azure Pipelines,
  Bitbucket Pipelines and Buildkite, and migration guides from the JUnit import, Qase, Test IT,
  ReportPortal, Allure and TestRail, with what is not ported and why.
