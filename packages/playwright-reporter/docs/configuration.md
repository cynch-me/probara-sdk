# Configuration

Every setting is an option of the reporter in `playwright.config`, and most have a `PROBARA_*`
variable too. Keep the token in the environment, the project in the config (or the environment),
and set the rest where it fits your pipeline.

## Quick path

1. Create an app token from the **Playwright** card in **Integrations** ([get a token](#get-a-token))
   and store it as a CI secret named `PROBARA_API_TOKEN`.
2. Set the project code: `projectId` in the reporter options, or `PROBARA_PROJECT`. A project code
   is a capital letter, then capital letters or digits (`SHOP`, `E2E`): any other value turns
   reporting off with an error.
3. Everything else has a default. The run is named after the CI build, and its branch, commit and
   build URL come from the CI on their own.

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  reporter: [['list'], ['@probara/playwright-reporter', { projectId: 'SHOP' }]],
});
```

## Get a token

Report with an app token. It belongs to your organization, not to a person:

1. As an admin or owner, open **Workspace › Integrations** in Probara and pick the **Playwright**
   card.
2. Enter a **Token name** after what uses it (the repository or the pipeline) and select
   **Create token**.
3. Select **Copy token**. It is shown once: store it as the CI secret `PROBARA_API_TOKEN` right away.

What an app token is:

- It uses no seat, and it keeps working when the person who created it leaves the organization.
- Its runs and results show the app and the token's name (such as **Playwright · e2e-ci**), not a
  person.
- It can only report: create automated runs, send reports (which can create cases and suites),
  upload result attachments and close runs. It cannot read anything. The
  [`probara` CLI](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/README.md) takes the
  same token for `run create` and `run close`.
- Revoke it from the same card when it may have leaked, then create a new one.

Reporting from CI needs a paid plan: on the free plan, Probara answers `403 forbidden`. The
[Playwright integration guide](https://docs.probara.net/en/guides/integrations/playwright/) covers
the card in detail.

Do not put the token in `playwright.config`: the config is committed. `apiToken` exists for code
that reads the token from its own secret store.

## Sources and precedence

The first source that sets a value wins:

| Order | Source                           | Example                                   |
| ----- | -------------------------------- | ----------------------------------------- |
| 1     | An option in `playwright.config` | `{ run: { name: 'Release 2.4' } }`        |
| 2     | A `PROBARA_*` variable           | `PROBARA_RUN_NAME=Nightly`                |
| 3     | CI detection                     | `CI #42` from the workflow and run number |
| 4     | The default                      | `Automated run 2026-09-29 14:05 UTC`      |

- An option set to `undefined` never hides its variable, and a blank variable counts as unset. To
  let a variable override an option, leave the option out (or pass `process.env.X ?? default`).
- Booleans accept `true`, `1`, `yes`, `on` and `false`, `0`, `no`, `off`. Lists are
  comma-separated in variables (`PROBARA_RUN_TAGS=nightly,smoke`).
- CI detection only fills the run's name and its source (branch, commit, build URL, and in GitHub
  Actions the workflow run that groups parallel jobs):
  [what each CI fills in](https://github.com/cynch-me/probara-sdk/blob/main/packages/core/README.md#ci-detection).

Options and variables can be mixed. This config sets the project and tags, and the pipeline adds
the environment with `PROBARA_ENVIRONMENT=staging`:

```ts
reporter: [
  ['list'],
  ['@probara/playwright-reporter', { projectId: 'SHOP', run: { tags: ['e2e', 'nightly'] } }],
],
```

## Options

<!-- options-table -->

| Option                     | Variable                              | Type                                                                                                                                            | Default                                               | What it does                                                                                                                                                                                          |
| -------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                  | `PROBARA_ENABLED`                     | `boolean`                                                                                                                                       | on                                                    | `false` turns reporting off: nothing is sent, and nothing is logged                                                                                                                                   |
| `apiToken`                 | `PROBARA_API_TOKEN`                   | `string`                                                                                                                                        | none (required)                                       | The app token. Keep it in the environment                                                                                                                                                             |
| `projectId`                | `PROBARA_PROJECT`                     | `string`                                                                                                                                        | none (required)                                       | The project code (capital letters and digits), such as `SHOP`                                                                                                                                         |
| `baseUrl`                  | `PROBARA_BASE_URL`                    | `string`                                                                                                                                        | `https://app.probara.net`                             | The Probara to report to ([self-hosted](#self-hosted-probara))                                                                                                                                        |
| `run.ulid`                 | `PROBARA_RUN_ULID`                    | `string`                                                                                                                                        | none: a new run                                       | Report into an existing run ([sharding](ci/sharding.md))                                                                                                                                              |
| `run.name`                 | `PROBARA_RUN_NAME`                    | `string`                                                                                                                                        | the CI build name, else `Automated run <date>`        | Name of a new run                                                                                                                                                                                     |
| `run.description`          | `PROBARA_RUN_DESCRIPTION`             | `string`                                                                                                                                        | none                                                  | Description of a new run                                                                                                                                                                              |
| `run.environment`          | `PROBARA_ENVIRONMENT`                 | `string`                                                                                                                                        | none                                                  | Environment of a new run by name, created when none matches ([run options](runs.md))                                                                                                                  |
| `run.environmentId`        | `PROBARA_ENVIRONMENT_ID`              | `string`                                                                                                                                        | none                                                  | Environment of a new run by ULID                                                                                                                                                                      |
| `run.milestone`            | `PROBARA_MILESTONE`                   | `string`                                                                                                                                        | none                                                  | Milestone of a new run by display id (`M-3`) or name                                                                                                                                                  |
| `run.milestoneId`          | `PROBARA_MILESTONE_ID`                | `string`                                                                                                                                        | none                                                  | Milestone of a new run by ULID                                                                                                                                                                        |
| `run.plan`                 | `PROBARA_PLAN`                        | `string`                                                                                                                                        | none                                                  | Test plan of a new run by display id (`PLAN-2`) or name: the run starts with its cases                                                                                                                |
| `run.configurations`       | `PROBARA_CONFIGURATIONS`              | `{ group, name }[]`                                                                                                                             | none                                                  | Configurations of a new run by name (`Browser=Chrome,OS=Linux`), each group once                                                                                                                      |
| `run.configurationUlids`   | `PROBARA_CONFIGURATION_ULIDS`         | `string[]`                                                                                                                                      | none                                                  | Configurations of a new run by ULID                                                                                                                                                                   |
| `run.tags`                 | `PROBARA_RUN_TAGS`                    | `string[]`                                                                                                                                      | none                                                  | Tags of a new run                                                                                                                                                                                     |
| `run.ulids`                | `PROBARA_RUN_ULIDS`                   | `Record<string, string>`                                                                                                                        | none                                                  | The run to reuse in each project (`WEB=<ulid>,API=<ulid>`) ([several projects](multi-project.md))                                                                                                     |
| `projects`                 | `PROBARA_PROJECTS`                    | `string[]`                                                                                                                                      | none                                                  | Other projects results may go to (`WEB,API`) ([several projects](multi-project.md))                                                                                                                   |
| `source`                   | —                                     | `false \| { branch, commit, buildUrl, provider, repository, commitAuthor, pullRequestNumber, workflow, ciRunId, ciRunAttempt, ciJob }`          | detected from the CI                                  | `false` sends no source; an object overrides the detected fields one by one                                                                                                                           |
| `source.branch`            | `PROBARA_BRANCH`                      | `string`                                                                                                                                        | detected from the CI                                  | Branch of the run source                                                                                                                                                                              |
| `source.commit`            | `PROBARA_COMMIT`                      | `string`                                                                                                                                        | detected from the CI                                  | Commit of the run source                                                                                                                                                                              |
| `source.buildUrl`          | `PROBARA_BUILD_URL`                   | `string`                                                                                                                                        | detected from the CI                                  | CI build URL of the run source                                                                                                                                                                        |
| `source.provider`          | —                                     | `string`                                                                                                                                        | detected from GitHub Actions                          | `github_actions` (detected) or `other`                                                                                                                                                                |
| `source.repository`        | —                                     | `string`                                                                                                                                        | detected from GitHub Actions                          | Repository of the run source, `owner/name`                                                                                                                                                            |
| `source.commitAuthor`      | —                                     | `string`                                                                                                                                        | detected from GitHub Actions                          | Who triggered the build                                                                                                                                                                               |
| `source.pullRequestNumber` | —                                     | `number`                                                                                                                                        | detected from GitHub Actions                          | Pull request of the build                                                                                                                                                                             |
| `source.workflow`          | —                                     | `string`                                                                                                                                        | detected from GitHub Actions                          | CI workflow of the run source                                                                                                                                                                         |
| `source.ciRunId`           | —                                     | `string`                                                                                                                                        | detected from GitHub Actions                          | CI run id: the jobs of one GitHub Actions run report into one run ([GitHub Actions](ci/github-actions.md#parallel-jobs-one-run-closed-by-the-final-job))                                              |
| `source.ciRunAttempt`      | —                                     | `number`                                                                                                                                        | detected from GitHub Actions                          | Attempt of the CI run: a re-run reports into a run of its own                                                                                                                                         |
| `source.ciJob`             | —                                     | `string`                                                                                                                                        | detected from GitHub Actions                          | CI job of the run source                                                                                                                                                                              |
| `createMissingCases`       | `PROBARA_CREATE_MISSING_CASES`        | `boolean`                                                                                                                                       | `true`                                                | Create a case for a test that matches none ([linking](linking.md#missing-cases))                                                                                                                      |
| `suiteUlid`                | `PROBARA_SUITE_ULID`                  | `string`                                                                                                                                        | the project root                                      | Suite that created cases go under                                                                                                                                                                     |
| `closeRun`                 | `PROBARA_CLOSE_RUN`                   | `boolean`                                                                                                                                       | `true` for a new run, `false` for a reused one        | Close the run at the end                                                                                                                                                                              |
| `closeRuns`                | —                                     | `Record<string, boolean>`                                                                                                                       | none                                                  | Close the run of each project (`{ SHOP: true, WEB: false }`) when `closeRun` is not set                                                                                                               |
| `uploadAttachments`        | `PROBARA_UPLOAD_ATTACHMENTS`          | `boolean`                                                                                                                                       | `true`                                                | `false` uploads no file ([attachments](attachments.md))                                                                                                                                               |
| `captureOutput`            | `PROBARA_CAPTURE_OUTPUT`              | `boolean`                                                                                                                                       | `false`                                               | Attach each attempt's stdout and stderr as `stdout.log` and `stderr.log`                                                                                                                              |
| `snap`                     | `PROBARA_SNAP`                        | `boolean`                                                                                                                                       | `false`                                               | This run takes part in [Probara Snap](snap.md#sharded-runs): set it in every shard of a sharded run                                                                                                   |
| `snapBuildName`            | `PROBARA_SNAP_BUILD_NAME`             | `string \| { values, get }`                                                                                                                     | `default`                                             | Name of the [Probara Snap](snap.md) build, or [the build of each test](snap.md#the-commit-and-the-branch), when one run uploads several builds                                                        |
| `snapScreenshots`          | `PROBARA_SNAP_SCREENSHOTS`            | `boolean`                                                                                                                                       | `false`                                               | Send the screenshots Playwright [takes by itself](snap.md#the-screenshots-playwright-takes-by-itself) to Probara Snap too, named after their test                                                     |
| `snapNonce`                | `PROBARA_SNAP_NONCE`                  | `string`                                                                                                                                        | detected from the CI                                  | What the shards of one CI run share, so their screenshots join one [Probara Snap](snap.md) build. Set without a shard, the build waits for [`probara snap finalize`](snap.md#jobs-that-share-a-nonce) |
| `snapBaseBranch`           | `PROBARA_SNAP_BASE_BRANCH`            | `string`                                                                                                                                        | the base of the pull request, else the default branch | The branch the [Probara Snap](snap.md#the-baseline) build is compared with                                                                                                                            |
| `snapPullRequest`          | `PROBARA_SNAP_PULL_REQUEST`           | `number \| false`                                                                                                                               | detected from the CI                                  | The pull or merge request of the [Probara Snap](snap.md#the-commit-and-the-branch) build, or `false` for none                                                                                         |
| `snapMode`                 | `PROBARA_SNAP_MODE`                   | `string`                                                                                                                                        | `ci`                                                  | `ci` compares the [Probara Snap](snap.md) build with the git history, `monitoring` with the [latest accepted one of its name](snap.md#watch-a-live-site)                                              |
| `snapSubset`               | `PROBARA_SNAP_SUBSET`                 | `boolean`                                                                                                                                       | detected from the command                             | [Only a part of the tests ran](snap.md#a-part-of-the-tests), so the screenshots the build does not hold are skipped, not removed                                                                      |
| `snapSkipped`              | `PROBARA_SNAP_SKIPPED`                | `boolean`                                                                                                                                       | —                                                     | The run takes no screenshots, and [its build passes at once](snap.md#skip-the-visual-tests)                                                                                                           |
| `snapReferenceBranch`      | `PROBARA_SNAP_REFERENCE_BRANCH`       | `string`                                                                                                                                        | —                                                     | The branch the [Probara Snap](snap.md#the-baseline) build is compared with instead of the base branch                                                                                                 |
| `snapReferenceCommit`      | `PROBARA_SNAP_REFERENCE_COMMIT`       | `string`                                                                                                                                        | —                                                     | The commit the [Probara Snap](snap.md#the-baseline) build is compared with, a full SHA                                                                                                                |
| `snapDiff`                 | `PROBARA_SNAP_DIFF`                   | `string \| { detectors, antialiasing }`                                                                                                         | —                                                     | How the screenshots of the run [are compared](snap.md#how-screenshots-are-compared), instead of the setting of the project. The variable takes a preset, or detectors as JSON                         |
| `snapDefaults`             | `PROBARA_SNAP_DEFAULTS`               | `{ ariaSnapshot, disableHover, scale, animations, css, fullPage, hide, mask, maskColor, remove, stabilize, timeout, viewports, type, quality }` | —                                                     | Capture options of [every screenshot of the run](snap.md#for-every-screenshot-of-the-run). JSON in the variable                                                                                       |
| `snapAllowEmpty`           | `PROBARA_SNAP_ALLOW_EMPTY`            | `boolean`                                                                                                                                       | —                                                     | With `snap`, a run [without screenshots](snap.md#a-run-without-screenshots) sends its build all the same                                                                                              |
| `snapOutput`               | `PROBARA_SNAP_OUTPUT`                 | `string`                                                                                                                                        | —                                                     | The folder the screenshots are saved in [instead of sent](snap.md#send-the-screenshots-later)                                                                                                         |
| `snapFailOnUploadFailure`  | `PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE` | `boolean`                                                                                                                                       | —                                                     | The run fails when its screenshots [cannot be sent](snap.md#when-the-upload-fails)                                                                                                                    |
| `statusMapping`            | `PROBARA_STATUS_MAPPING`              | `{ passed, failed, skipped, blocked }`                                                                                                          | none                                                  | Send a status as another (`failed=blocked`) ([statuses](statuses.md#status-mapping-and-filter))                                                                                                       |
| `statusFilter`             | `PROBARA_STATUS_FILTER`               | `string[]`                                                                                                                                      | none                                                  | Send no result with these statuses, after the mapping (`skipped`)                                                                                                                                     |
| `resultsFile`              | `PROBARA_RESULTS_FILE`                | `string`                                                                                                                                        | none                                                  | JSON file for what could not be sent ([results file](results-file.md))                                                                                                                                |
| `assignFailedTo`           | `PROBARA_ASSIGN_FAILED_TO`            | `string[]`                                                                                                                                      | none                                                  | Assign each failed result without an assignee to one of these members, in turn (`ana@example.com,bo@example.com`)                                                                                     |
| `debug`                    | `PROBARA_DEBUG`                       | `boolean`                                                                                                                                       | `false`                                               | Log every request ([debugging](debugging.md))                                                                                                                                                         |
| `rootDir`                  | —                                     | `string`                                                                                                                                        | Playwright's `rootDir`                                | Directory the file paths of automation keys are relative to ([keys](linking.md#automation-keys))                                                                                                      |
| `chunkSize`                | —                                     | `number`                                                                                                                                        | `500`                                                 | Results per report request, 1 to 500                                                                                                                                                                  |
| `timeoutMs`                | —                                     | `number`                                                                                                                                        | `30000`                                               | Timeout of one HTTP attempt, in milliseconds, 1 to 600000 ([network](network.md))                                                                                                                     |
| `maxRetries`               | —                                     | `number`                                                                                                                                        | `4`                                                   | Retries of a failed request, 0 to 10                                                                                                                                                                  |
| `attachmentConcurrency`    | —                                     | `number`                                                                                                                                        | `2`                                                   | Results whose attachments upload at the same time, 1 to 8                                                                                                                                             |

The reporter sends its own name and version in the `User-Agent` (such as
`probara-playwright-reporter/0.1.0 probara-core/0.2.0 node/22.12.0`); there is no option for it.

For code and tests, the reporter also takes the seams of `@probara/core`. They have no variable,
and a `playwright.config` rarely needs them:

<!-- runtime-options-table -->

| Option   | Variable | Type                           | Default                     | What it does                                             |
| -------- | -------- | ------------------------------ | --------------------------- | -------------------------------------------------------- |
| `logger` | —        | `{ debug, info, warn, error }` | `[probara]` lines on stderr | Where the reporter logs                                  |
| `env`    | —        | `Record<string, string>`       | `process.env`               | Where `PROBARA_*` and CI variables are read from         |
| `fetch`  | —        | `function`                     | the global `fetch`          | The HTTP client                                          |
| `sleep`  | —        | `function`                     | `setTimeout`                | Waits between retries                                    |
| `random` | —        | `function`                     | `Math.random`               | Jitter of the retry backoff                              |
| `now`    | —        | `function`                     | the current time            | Clock of the default run name and of `Retry-After` dates |

## What happens with each setup

| Setup                                        | What the reporter does                                                  |
| -------------------------------------------- | ----------------------------------------------------------------------- |
| No token and no project, or `enabled: false` | Stays off and quiet: nothing is sent, nothing is logged (but at debug). |
| Only one of them, or an invalid value        | Reporting is off; each problem is logged, and the tests run as usual.   |
| A token and a project, every value valid     | Reports.                                                                |

A value of the wrong type (such as `run.tags: 'nightly'` instead of a list) is an invalid value:

<!-- project: invalid, reports: none -->

```ts
reporter: [['@probara/playwright-reporter', { projectId: 'SHOP', run: { tags: 'nightly' } }]],
```

<!-- output: invalid -->

```text
$ npx playwright test
[probara] Probara reporting is off: run.tags must be a list of strings
```

Problems name the option or the variable at fault, never its value, so a token never shows up.

## Turn reporting off

Set `enabled: false` or `PROBARA_ENABLED=false`, or leave the token out: the reporter sends nothing
and stays quiet. Builds of pull requests from forks get no secrets, so they report nothing on
their own. To keep what a run could not send, even with reporting off, set a
[results file](results-file.md).

## Self-hosted Probara

Point the reporter at another Probara with `baseUrl` or `PROBARA_BASE_URL`: the URL of the app,
without a path. Requests go to that host and nowhere else. For a private certificate authority or
a proxy, see [network](network.md).

## See also

- [Run options](runs.md): the run's name, environment, milestone, plan and configurations.
- [Debugging](debugging.md): what the reporter logs and why.
