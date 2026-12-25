# Probara Snap in CI

A Probara Snap build is one per commit, build name and mode, whether one job takes the screenshots or
twenty do. This page shows the jobs that need something more than "run the tests". The examples are
for GitHub Actions; the variables and the commands are the same in every CI. `PROBARA_API_TOKEN` and
`PROBARA_PROJECT` are set as in [your CI's guide](../../README.md#documentation).

The reporters for Playwright, Vitest, Cypress and Storybook read the variables of this page too.

## What to check out

Probara compares a build with one of an earlier commit of its history. The commands read that history
from the checkout and fetch what a shallow clone lacks. A full clone saves that step:

```yaml
- uses: actions/checkout@v5
  with:
    fetch-depth: 0
```

The base branch is the one the pull request targets. Without a pull request, it is
`PROBARA_SNAP_BASE_BRANCH`, else the one of the Snap settings of the project, else the default branch
of the repository.

## Parallel jobs

Jobs that know their total pass it, and the last one completes the build:

```yaml
jobs:
  visual:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        shard: [1, 2, 3]
    steps:
      - uses: actions/checkout@v5
      - run: ./take-screenshots.sh ${{ matrix.shard }}/3
      - run: npx @probara/cli snap upload screenshots --shard ${{ matrix.shard }}/3
```

Jobs that do not know it join with `--parallel`, and a last job completes the build:

```yaml
jobs:
  visual:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        suite: [checkout, account]
    steps:
      - uses: actions/checkout@v5
      - run: npx @probara/cli snap upload screenshots --parallel
  finalize:
    needs: visual
    if: always()
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: npx @probara/cli snap finalize --skip-if-empty
```

Every job of a build must say the same of it: the commit, the total, the mode, the subset and the
reference. Probara refuses a job that differs, and the log names what differs. Set those in the `env`
of the workflow, not in one job.

### Run the failed jobs again

**Re-run failed jobs** of GitHub Actions runs only some shards. With `--shard`, or a sharded reporter,
Probara takes the screenshots of the others from the attempt before, so the new build is whole.

That needs a new nonce for each attempt, which the default one is. If you set the nonce yourself,
hold the attempt in it:

```yaml
env:
  PROBARA_SNAP_NONCE: ${{ github.run_id }}-${{ github.run_attempt }}
```

## A part of the tests

When a job takes only some of the screenshots, say so. The others are then skipped, not removed, and
the build is never a baseline:

```bash
probara snap upload screenshots --files "checkout/**/*.png" --subset
```

With a reporter, set `PROBARA_SNAP_SUBSET=true` (`snapSubset`). The reporters set it on their own when
the command picks its tests by what changed or failed, such as `--only-changed` or `--last-failed`. They
do not when it filters by name, file or tag: a command that always does is your whole visual suite,
and as a subset it would never have a baseline.

## Skip the visual tests

A pull request that only touches the docs still needs the status when it is a required check:

```yaml
jobs:
  changes:
    runs-on: ubuntu-latest
    outputs:
      app: ${{ steps.filter.outputs.app }}
    steps:
      - uses: actions/checkout@v5
      - id: filter
        uses: dorny/paths-filter@v3
        with:
          filters: |
            app: ['src/**', 'package-lock.json']
  skip:
    needs: changes
    if: needs.changes.outputs.app == 'false'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: npx @probara/cli snap skip
```

## Merge queue

Run the workflow on `merge_group` too:

```yaml
on:
  pull_request:
  merge_group:
```

Nothing else is needed: the build is of the commit of the queue, compared with the branch it merges
into, and names the pull request of the queue branch. GitHub names only the last pull request of a
group. When your workflow knows the others, give them all, and the changes accepted in each one count:

```bash
export PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS="41,42"
probara snap upload screenshots
```

## Watch a live site

A build in monitoring mode is compared with the latest accepted monitoring build of its name, not with
the history of git. Run it on a schedule, under a name of its own:

```yaml
on:
  schedule:
    - cron: '0 6 * * *'

jobs:
  watch:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: ./take-screenshots.sh https://shop.example.com
      - run: npx @probara/cli snap upload screenshots --mode monitoring --build-name production
```

## Compare with something else

`--reference-branch` compares with the newest baseline of that branch, and `--reference-commit` with
the build of that commit:

```bash
probara snap upload screenshots --reference-branch release/2.4
```

## When Probara cannot be reached

A reporter never fails the tests because of Probara Snap. The commands do exit 1, so a job that sends
nothing is seen. To let it pass:

```bash
probara snap upload screenshots --ignore-upload-failures
```

To fail a job on visual changes, wait for the build with
[`probara snap wait --fail-on-changes`](../commands.md#probara-snap-wait).
