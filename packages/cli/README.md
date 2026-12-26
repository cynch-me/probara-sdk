<p align="center">
  <a href="https://probara.net"><img src="https://raw.githubusercontent.com/cynch-me/probara-sdk/main/.github/assets/probara-mark.png" alt="Probara" width="120"></a>
</p>

<h1 align="center">@probara/cli</h1>

<p align="center">JUnit XML in, a closed Probara run out. Any framework, any CI.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@probara/cli"><img src="https://img.shields.io/npm/v/@probara/cli?style=flat-square&color=5b3fd6&logo=npm" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@probara/cli"><img src="https://img.shields.io/npm/dm/@probara/cli?style=flat-square&color=5b3fd6" alt="npm downloads"></a>
  <a href="https://github.com/cynch-me/probara-sdk/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/cynch-me/probara-sdk/release.yml?branch=main&style=flat-square&label=CI&logo=githubactions&logoColor=white" alt="CI status"></a>
  <a href="https://github.com/cynch-me/probara-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-5b3fd6?style=flat-square" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.12-5b3fd6?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22.12 or later">
</p>

<p align="center">
  <a href="#quick-start-60-seconds"><b>Quick start</b></a>
  ·
  <a href="#documentation"><b>Documentation</b></a>
  ·
  <a href="https://probara.net"><b>Probara</b></a>
  ·
  <a href="https://github.com/cynch-me/probara-sdk"><b>Probara SDK</b></a>
</p>

The `probara` command imports JUnit XML test results into [Probara](https://probara.net) from any
CI. It reads the reports your test framework already writes, links each test to its Probara test
case, creates the cases that are missing, uploads the files the reports reference, and closes the
run once everything is in. It also syncs the scenarios of Gherkin `.feature` files, and imports the
results of Cucumber JSON reports ([Gherkin](docs/gherkin.md)), and manages the Vises of Probara
Vis: it uploads a test's recording or screenshot, with the console, network and actions of its
Playwright trace, as a new Vis, and records a page of a browser an agent drives, over the Chrome
DevTools Protocol, as a replay Vis ([`probara vis`](docs/commands.md#probara-vis)). It also manages the
recording links anyone records their screen with ([recording links](docs/commands.md#recording-links)), and gives the built files of an app debug IDs and uploads their source maps for Probara error monitoring ([source maps](docs/commands.md#source-maps), with the [Angular CLI](docs/commands.md#angular-cli) too; Vite, webpack, esbuild and Rollup have [bundler plugins](docs/commands.md#bundler-plugins) that do it during the build). It wraps cron jobs too, sending the check-ins of their monitor ([cron monitoring](docs/commands.md#cron-monitoring)). cucumber-js reports with its attachments, at the end of the run, through [`@probara/cucumber-reporter`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cucumber-reporter/README.md).

<p align="center">
  <img src="https://raw.githubusercontent.com/cynch-me/probara-sdk/main/.github/assets/demo.svg" alt="A terminal runs probara import junit junit.xml: 10 results (7 passed, 2 failed, 1 skipped) are recorded in run R-1, which is closed, with a link to the run." width="100%">
</p>

It also reads the results of Bazel builds and of Xcode result bundles, and
[`probara run`](docs/commands.md#probara-run) wraps a test command so that tests quarantined in Probara
do not fail the job ([quarantine](docs/quarantine.md)).

It understands the JUnit dialects of these tools, and detects each one per file:

| Framework              | Writer                           | Dialect         |
| ---------------------- | -------------------------------- | --------------- |
| Jest                   | `jest-junit`                     | `jest`          |
| pytest                 | `--junitxml`                     | `pytest`        |
| Playwright             | the `junit` reporter             | `playwright`    |
| Java (Maven)           | Maven Surefire                   | `surefire`      |
| Go                     | `gotestsum --junitfile`          | `gotestsum`     |
| Cypress                | `cypress-junit`                  | `cypress-junit` |
| Vitest                 | `vitest run --reporter=junit`    | `vitest`        |
| Anything else in JUnit | any JUnit XML (`testsuite` tree) | `generic`       |

## Requirements

- Node.js 22.12 or later, on the machine that runs the import (a Python, Java or Go job needs Node
  too).
- A Probara app token, created from the **Probara CLI** card in **Integrations**
  ([get a token](docs/configuration.md#get-a-token)), and the code of the project to report into
  (such as `SHOP`). Reporting from CI needs a paid plan. Check the **Test reporting** scope to
  report, and **Error monitoring** for `sourcemaps upload` and the `releases` commands that write. The `vis` commands need a personal API
  token instead, and no project ([Probara Vis](docs/commands.md#probara-vis)).

## Install

Run it without installing, or add it to a project:

```bash
npx @probara/cli --version
npm i -D @probara/cli
```

### Run it from a checkout

To try a change that is not released yet, build this repository once, then run the built bin with
Node:

```bash
git clone https://github.com/cynch-me/probara-sdk.git
cd probara-sdk
corepack enable
pnpm install
pnpm build
node packages/cli/dist/cli.js --version
```

To type `probara` like the docs do, add an alias in the checkout:
`alias probara="node $PWD/packages/cli/dist/cli.js"`. `pnpm build` builds `@probara/core` first;
the CLI finds it through the workspace link, so keep the checkout where it is.

## Quick start (60 seconds)

1. Create an app token with the **Test reporting** scope from the **Probara CLI** card in
   **Integrations** ([get a token](docs/configuration.md#get-a-token)), and keep it in the environment. The CLI has
   no `--token` flag, so the token never shows up in a process list or a CI log:

   ```bash
   export PROBARA_API_TOKEN="probara_app_your_token"
   export PROBARA_PROJECT=SHOP
   ```

2. Check what would be sent. A dry run needs no token and sends nothing:

   ```bash
   probara import junit junit.xml --dry-run
   ```

3. Import the report:

   ```bash
   probara import junit junit.xml
   ```

The log goes to stderr and ends with a link to the run:

<!-- output: import -->

```text
$ probara import junit junit.xml
[probara] junit.xml: jest, 10 results
[probara] Results: 10 (7 passed, 2 failed, 1 skipped, 0 blocked)
[probara] Project: SHOP
[probara] Run: new run "Automated run 2026-09-29 14:05 UTC"
[probara] Base URL: https://app.probara.net
[probara] Missing cases: created
[probara] Attachments: on
[probara] Recorded 10 results (10 new cases, 0 unmatched) in R-1 (closed): https://app.probara.net/projects/SHOP/runs/R-1
```

> [!TIP]
> In CI, run the same command after the tests, even when they failed. Failed tests do not fail the
> step: only a reporting problem does ([exit codes](docs/exit-codes.md)). Pick your CI in
> [the CI guides](#documentation).

Import several files or a folder into one run, and quote globs so the shell leaves them to
`probara`:

```bash
probara import junit "reports/**/*.xml"
probara import junit target/surefire-reports
```

## GitHub Actions: parallel jobs, one run

In GitHub Actions every job of one workflow run that imports without a run ULID goes into the
same run. Nothing else is needed: a job that ends after another one closed the run opens it again.

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        shard: [1, 2, 3]
    steps:
      # ... checkout, install, run the tests of the shard ...
      - if: always()
        run: npx @probara/cli import junit reports/junit.xml
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
```

A workflow Probara launched for one of its runs gets the run's ULID as the input
`probara_run_id`: set `PROBARA_RUN_ULID: ${{ inputs.probara_run_id }}` and every job reports into
that run, which stays open until `probara run close`. To close the run only once, see the
[GitHub Actions guide](docs/ci/github-actions.md#parallel-jobs-one-run).

## Documentation

| Page                                        | What it covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Commands](docs/commands.md)                | `run`, `import junit`, `import cucumber`, `import bazel`, `import xcresult`, `import results`, `validate junit`, `validate bazel`, `run create`, `run close`, `sync gherkin`, `snap upload`, `snap finalize`, `snap wait`, `snap skip`, `snap download`, `vis`, `sourcemaps inject`, `sourcemaps upload`, `releases new`, `releases finalize`, `releases archive`, `releases restore`, `releases set-commits`, `releases deploys new`, `releases gate`, `monitors run`, with their full `--help` |
| [Gherkin](docs/gherkin.md)                  | Syncing `.feature` files as cases, and importing Cucumber JSON results                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [Configuration](docs/configuration.md)      | Every option, its variable and default; precedence; self-hosted Probara                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [Linking tests to cases](docs/linking.md)   | Case ids in names and properties, automation keys, missing cases                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [JUnit mapping and dialects](docs/junit.md) | How each framework's JUnit becomes results, and how to produce it                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [Attachments](docs/attachments.md)          | Files referenced by the reports, test output, limits                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [Quarantine](docs/quarantine.md)            | Passing the job when only quarantined tests failed: `probara run`, and `--fail-on-failed-tests`                                                                                                                                                                                                                                                                                                                                                                                                  |
| [Exit codes](docs/exit-codes.md)            | What each code means and how to fail or pass CI on purpose                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [Troubleshooting](docs/troubleshooting.md)  | Problems and their solutions                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [Debugging](docs/debugging.md)              | `--dry-run`, `--debug`, `--json`, stdout and stderr                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [Network](docs/network.md)                  | Timeouts, retries, rate limits, proxies and certificates                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [Upgrading](docs/upgrade.md)                | Versioning policy and the automation key contract                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [Changelog](CHANGELOG.md)                   | What changed in each version                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

CI guides: [GitHub Actions](docs/ci/github-actions.md), [GitLab CI](docs/ci/gitlab.md),
[Jenkins](docs/ci/jenkins.md), [Azure Pipelines](docs/ci/azure-pipelines.md),
[CircleCI](docs/ci/circleci.md), [Bitbucket Pipelines](docs/ci/bitbucket.md),
[Buildkite](docs/ci/buildkite.md), [sharded runs](docs/ci/sharding.md), and
[Probara Snap in CI](docs/ci/snap.md), with [Turborepo or Nx](docs/ci/cached-pipelines.md) too.

## How it works

`probara` parses every file before it sends anything, so one invalid file sends nothing. Each
testcase becomes a result for `@probara/core`, which builds its automation key, keeps every field
inside the API limits, sends the results in chunks with retries, and closes the run. Library
authors can build on [`@probara/core`](https://github.com/cynch-me/probara-sdk/blob/main/packages/core/README.md) directly.

## License

[Apache License 2.0](./LICENSE).

<br>

<p align="center">
  <sub>Part of the <a href="https://github.com/cynch-me/probara-sdk">Probara SDK</a> · <a href="https://probara.net">probara.net</a> · <a href="https://docs.probara.net">Probara docs</a></sub>
</p>
