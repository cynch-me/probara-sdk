# GitHub Actions

Sync the feature files on the default branch, then run the tests with the formatter. The token is a
repository secret named `PROBARA_API_TOKEN`.

```yaml
name: BDD

on:
  push:
    branches: [main]
  pull_request:

jobs:
  sync-gherkin:
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    env:
      PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
      PROBARA_PROJECT: SHOP
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npx @probara/cli sync gherkin "features/**/*.feature"

  test:
    runs-on: ubuntu-latest
    env:
      PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
      PROBARA_PROJECT: SHOP
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npm ci
      - run: npx cucumber-js --format @probara/cucumber-reporter
```

The `sync-gherkin` job runs on the default branch only, so Git holds the cases before the pull requests
run their tests. Use `--format-options` or `cucumber.js` for the project of a run that is not
`PROBARA_PROJECT`. See [configuration](../configuration.md).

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
        area: [cart, checkout]
    env:
      PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
      PROBARA_PROJECT: SHOP
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npm ci
      - run: npx cucumber-js --format @probara/cucumber-reporter "features/${{ matrix.area }}/**/*.feature"
```

To close the run only once, after the last job, set `PROBARA_CLOSE_RUN: false` (or `closeRun: false` under `formatOptions.probara`) in the test jobs and add
a final job. `probara run close` needs no ULID there; `needs` makes it wait for every test job, and
`if: always()` runs it when they fail:

```yaml
close-run:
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
    - run: npx @probara/cli run close
```

- **A job that ends after that final job** opens the run again, and with `PROBARA_CLOSE_RUN: false` nothing
  closes it then: name every job that reports in `needs`.
- **An open run that somebody closes** in Probara, or with `probara run close --run-ulid`, and one that somebody
  aborts, take no more jobs (409 `ci_run_closed`): the formatter logs why, sends nothing more, and the tests keep their own exit code. Run the workflow again: it reports into a new run.
  A run that a job already closed cannot be closed again: a later job still opens it.
- **Files of the results**: a project that takes no results in closed runs refuses the files a job is still
  uploading when another one closes the run. Close it only once there.
- **A re-run** of the workflow is another attempt: it reports into a run of its own.

## A run launched from Probara

When Probara starts the workflow for one of its runs, it passes the run's ULID as the workflow
input `probara_run_id`. Expose it as `PROBARA_RUN_ULID`, and every job reports into that run
instead of the run of the workflow run. That run stays open when the jobs end: a final job with
`probara run close` closes it. Add the
input under `on`, next to `push`, and the variable at the top level of the workflow:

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
| Run name      | `GITHUB_WORKFLOW #GITHUB_RUN_NUMBER`, such as `BDD #42`                               |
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
In GitHub Actions the commit must be a 7 to 64 character hex SHA; another value is left out
with a warning.

## Fork pull requests

GitHub gives a workflow of a pull request from a fork no secrets, so there is no Probara token and the formatter stays off. Such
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
