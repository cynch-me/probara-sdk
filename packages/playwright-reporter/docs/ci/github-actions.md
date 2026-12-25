# GitHub Actions

The reporter runs inside `npx playwright test`: give that step the token, and every test is
reported as it runs. No separate report step is needed.

## 1. Add the secret

In the repository (or organization): **Settings → Secrets and variables → Actions → New
repository secret**, named `PROBARA_API_TOKEN`, holding an app token from the **Playwright** card
in **Integrations** ([get a token](../configuration.md#get-a-token)). The project code is not a
secret: put it in `playwright.config` (`projectId`) or in the workflow (`PROBARA_PROJECT`).

## 2. Give the test step the token

A complete workflow, with the reporter registered in `playwright.config` as in the
[quick start](../../README.md#quick-start):

```yaml
name: Playwright

on:
  push:
    branches: [main]
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npm ci
      - run: npx playwright install --with-deps
      - name: Run Playwright tests
        run: npx playwright test
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
```

- **Node.js**: the reporter needs Node.js 22.12 or later, like the rest of your Playwright run.
- **Failed tests fail the step, reporting problems do not**: Playwright's exit code stays the
  tests' own ([reporting never breaks your test run](../../README.md#reporting-never-breaks-your-test-run)).
- **Pin the version** in `package.json` (or the lockfile), so a new release never changes a
  pipeline by surprise ([upgrading](../upgrade.md)).

## Sharded jobs: one run with `merge-reports`

Shards write Playwright blob reports, and one job merges them with the reporter: the whole
pipeline becomes one run, attempts and attachments included. Register `blob` on CI and the reporter
elsewhere:

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  reporter: process.env.CI ? 'blob' : [['list'], ['@probara/playwright-reporter']],
});
```

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        shardIndex: [1, 2, 3, 4]
        shardTotal: [4]
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npm ci
      - run: npx playwright install --with-deps
      - run: npx playwright test --shard=${{ matrix.shardIndex }}/${{ matrix.shardTotal }}
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() }}
        with:
          name: blob-report-${{ matrix.shardIndex }}
          path: blob-report
          retention-days: 1

  report:
    needs: test
    if: ${{ !cancelled() }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npm ci
      - uses: actions/download-artifact@v4
        with:
          path: all-blob-reports
          pattern: blob-report-*
          merge-multiple: true
      - run: npx playwright merge-reports --reporter @probara/playwright-reporter ./all-blob-reports
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
```

To report while the shards run instead, let every shard report into the workflow run's own run:
see the next section.

## Parallel jobs: one run

In GitHub Actions the run's source names the workflow run: its repository, run id and attempt. Every job
that reports without `run.ulid` goes into the same run, with nothing to set up. The first one creates it, each
one closes it when it ends, and a job that ends later opens it again.

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        shard: [1, 2]
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npm ci
      - run: npx playwright install --with-deps
      - run: npx playwright test --shard=${{ matrix.shard }}/2
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
```

To close the run only once, after the last job, set `PROBARA_CLOSE_RUN: false` (or `closeRun: false`) in the test jobs and add
a final job. `probara run close` needs no ULID there; `needs` makes it wait for every test job, and
`if: always()` runs it when they fail:

```yaml
probara:
  needs: test
  if: always()
  runs-on: ubuntu-latest
  steps:
    - uses: actions/setup-node@v5
      with:
        node-version: 22
    - run: npx @probara/cli run close
      env:
        PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
        PROBARA_PROJECT: SHOP
```

- **A job that ends after that final job** opens the run again, and with `PROBARA_CLOSE_RUN: false` nothing
  closes it then: name every job that reports in `needs`.
- **An open run that somebody closes** in Probara, or with `probara run close --run-ulid`, and one that somebody
  aborts, take no more jobs (409 `ci_run_closed`): the reporter logs why, sends nothing more, and the tests keep their own exit code. Run the workflow again: it reports into a new run.
  A run that a job already closed cannot be closed again: a later job still opens it.
- **Files of the results**: a project that takes no results in closed runs refuses the files a job is still
  uploading when another one closes the run. Close it only once there.
- **A re-run** of the workflow is another attempt: it reports into a run of its own.

## A run launched from Probara

When Probara starts the workflow for one of its runs, it passes the run's ULID as the workflow
input `probara_run_id`. Expose it as `PROBARA_RUN_ULID`, and every job reports into that run
instead of the run of the workflow run. That run stays open when the jobs end: a final job with
`probara run close` closes it:

```yaml
on:
  workflow_dispatch:
    inputs:
      probara_run_id:
        description: The Probara run to report into
        required: false

env:
  PROBARA_RUN_ULID: ${{ inputs.probara_run_id }}
```

## What CI detection fills in

With `GITHUB_ACTIONS=true`, the run gets these values unless an option or a `PROBARA_*` variable
sets them:

| Field         | From                                                                                  |
| ------------- | ------------------------------------------------------------------------------------- |
| Run name      | `GITHUB_WORKFLOW #GITHUB_RUN_NUMBER`, such as `Playwright #42`                        |
| Branch        | `GITHUB_HEAD_REF` (the pull request's branch), else `GITHUB_REF_NAME`; none for a tag |
| Commit        | `GITHUB_SHA`                                                                          |
| Build URL     | `GITHUB_SERVER_URL/GITHUB_REPOSITORY/actions/runs/GITHUB_RUN_ID`                      |
| Repository    | `GITHUB_REPOSITORY`                                                                   |
| Commit author | `GITHUB_ACTOR`                                                                        |
| Pull request  | `<n>` of `GITHUB_REF` `refs/pull/<n>/merge`                                           |
| Workflow      | `GITHUB_WORKFLOW`                                                                     |
| CI run        | `GITHUB_RUN_ID`, attempt `GITHUB_RUN_ATTEMPT`                                         |
| CI job        | `GITHUB_JOB`                                                                          |

On `pull_request` events the commit is the branch's last one, read from the event
(`GITHUB_EVENT_PATH`): `GITHUB_SHA` is the merge commit GitHub made.
In GitHub Actions the commit must be a 7 to 40 character hex SHA; another value is left out
with a warning.

## Fork pull requests

GitHub gives a workflow of a pull request from a fork no secrets, so there is no Probara token and the reporter stays off. Such
a job can still report with the token GitHub gives every job:

1. In Probara, connect the GitHub App, link the repository to the project, and turn on reports from forks
   in the project's stability settings. It is off by default.
2. Pass `GITHUB_TOKEN` to the test step, with the permissions Probara checks it with:

```yaml
permissions:
  actions: read
  contents: read
  pull-requests: read

env:
  PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
  GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
  PROBARA_PROJECT: SHOP
```

The job exchanges that token with Probara for a short credential that can only report this workflow run
and read the quarantine. A `PROBARA_API_TOKEN` always wins.

- Results of a fork show in Probara, but never change the state of a test, create a case or count in the
  rates. Attachments are not sent, and the job does not close
  its run.
- Quarantine works: a quarantined failure does not fail the job.
- When Probara refuses, one warning says so and the tests keep their exit code.
- It works for `pull_request` only. Do not use `pull_request_target` to get the secret into a fork build:
  it runs the fork's code with your secrets.

## See also

- [Sharding](sharding.md): every way to get one run for a sharded pipeline.
- [Results file](../results-file.md): keep what could not be sent.
- [Troubleshooting](../troubleshooting.md).
