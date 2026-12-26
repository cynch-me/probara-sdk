# Probara Snap in CI

A Probara Snap build is one per commit, build name and mode, whether one job takes the screenshots or
twenty do. This page shows the jobs that need something more than "run the tests". The examples are
for GitHub Actions; the variables and the commands are the same in every CI.

The reporters for Playwright, Vitest, Cypress and Storybook read the variables of this page too, and
sign in the same way.

## Credentials

| Credential                                   | For                                       | What you store      |
| -------------------------------------------- | ----------------------------------------- | ------------------- |
| [App token or upload key](#a-token)          | Any CI                                    | `PROBARA_API_TOKEN` |
| [The identity of the job](#without-a-secret) | GitHub Actions, in your own repository    | Nothing             |
| [The pull request itself](#forks)            | Pull requests of forks, on GitHub Actions | Nothing             |

They are tried in that order, and only one is used: a token that is set is never replaced, and a job
with an identity Probara refuses does not try as a fork. `--debug` (`PROBARA_DEBUG=true`) says which
one was used. All need a paid plan.

### A token

Set `PROBARA_API_TOKEN` and `PROBARA_PROJECT` as in [your CI's guide](../../README.md#documentation).
An app token of the organization sends test results too. An **upload key** does the same in one project
only: an owner or an admin creates it in the Snap settings of the project, and may give it a date to
expire.

### Without a secret

GitHub Actions can tell Probara which job is running, so there is no token to store or rotate:

1. Install the GitHub integration in Probara, and set the repository as the **Default** one of the
   project.
2. Turn on GitHub Actions sign-in (`githubOidcEnabled`) in the Snap settings of the project.
3. Give the job the permission `id-token: write`. Setting `permissions` takes away the others, so
   name `contents: read` too:

```yaml
jobs:
  visual:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v5
      - run: ./take-screenshots.sh
      - run: npx @probara/cli snap upload screenshots
```

`PROBARA_PROJECT` is needed only when several projects use the repository. It works on `push`,
`pull_request`, `merge_group`, `schedule` and `workflow_dispatch` of a branch, and on `deployment`, `deployment_status`,
`release`, `create`, `repository_dispatch` and tags: Probara takes the branch and the pull request from GitHub when the job knows
none; not on `pull_request_target` or `workflow_run`, nor on GitHub Enterprise Server.

The job gets a token of 10 minutes, renewed while it uploads. It reaches only the Snap builds of its
commit. `probara snap download` does not sign in this way: give that step an app token, an upload key
of the project or a personal API token in `PROBARA_API_TOKEN`.

### Forks

GitHub gives the pull request of a fork no secret and no identity. Turn on uploads from forks
(`tokenlessEnabled`) in the Snap settings, with the integration and the **Default** repository of the
section above. The job needs nothing else:

```yaml
on: pull_request

jobs:
  visual:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v5
      - run: ./take-screenshots.sh
      - run: npx @probara/cli snap upload screenshots
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
```

The same job serves your own branches and the forks: the secret is empty in a fork, and
`id-token: write` gives it nothing. Do not switch to `pull_request_target` for this: it would run the
code of the fork with your secrets.

- The build is of the head commit of the pull request, in mode `ci`. A pull request that got a newer
  commit is refused.
- It becomes a baseline only once a person accepts it, and its screenshots count in your plan.
- The job reads nothing of Probara: `probara snap wait` needs one of the other credentials.

A pull request of **Dependabot** is not from a fork, since its branch is in your repository, but GitHub gives its runs no
Actions secret and a read-only token. Let the job sign in with `id-token: write`, as above, or save the token again as a
[Dependabot secret](https://docs.github.com/en/code-security/dependabot/troubleshooting-dependabot/troubleshooting-dependabot-on-github-actions)
named `PROBARA_API_TOKEN`. The uploads from forks do not cover it.

### Test results

These two sign in to Snap alone. The results of a test run still need `PROBARA_API_TOKEN`, or in the pull
request of a fork its [`GITHUB_TOKEN`](github-actions.md#fork-pull-requests). Without either,
a reporter with `snap: true` (`PROBARA_SNAP=true`) sends the screenshots, not the results, and its log
says so.

### When Probara refuses the job

The log gives the reason and what to do. The most common ones:

| Code                                                       | What to do                                                                                                   |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `snap_oidc_not_enabled`                                    | Turn on GitHub Actions sign-in in the Snap settings                                                          |
| `github_app_not_installed`, `github_repository_not_linked` | Install the integration, and set the repository as the **Default** one                                       |
| `snap_tokenless_unavailable`                               | Turn on uploads from forks, and check the integration and the repository                                     |
| `snap_project_ambiguous`                                   | Set `PROBARA_PROJECT`                                                                                        |
| `snap_commit_mismatch`                                     | Nothing: the pull request has a newer commit, whose own run sends its build                                  |
| `snap_ci_token_mismatch`                                   | Leave the commit, branch and pull request unset, and give the pull requests of a queue only on `merge_group` |
| `snap_branch_unresolved`                                   | Set `PROBARA_BRANCH`: the commit is the newest one of no branch, or of several                               |
| `snap_oidc_event_unsupported`                              | Run the job on one of the events above                                                                       |

## What to check out

Probara compares a build with one of an earlier commit of its history. The commands read that history
from the checkout and fetch what a shallow clone lacks, in steps up to 5,000 commits and for about a minute. A full clone saves that
step, and reaches a baseline older than that:

```yaml
- uses: actions/checkout@v5
  with:
    fetch-depth: 0
```

When the checkout has no history, Probara reads the commits from GitHub or GitLab, if the project is connected to it. In a
pull request of a fork it always reads them itself.

The base branch is the one the pull request targets. Without a pull request, it is
`PROBARA_SNAP_BASE_BRANCH`, else the one of the Snap settings of the project, else the default branch
of the repository.

### After a deployment

A run of `deployment` or `deployment_status` is of the commit that was deployed and of the branch
`deployment/<environment>`, such as `deployment/Preview`, whatever branch holds the commit: the preview of a commit of
`main` is never a baseline of `main`. It is compared as any other branch. With a
`PROBARA_API_TOKEN`, and `GITHUB_TOKEN` in the environment of the step, the build is also linked to the open pull request
of the commit. A job that [signs in](#credentials) sends the deployment alone.

```yaml
on: deployment_status

jobs:
  visual:
    if: github.event.deployment_status.state == 'success'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: read
    steps:
      - uses: actions/checkout@v5
      - run: ./take-screenshots.sh ${{ github.event.deployment_status.environment_url }}
      - run: npx @probara/cli snap upload screenshots
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          GITHUB_TOKEN: ${{ github.token }}
```

A run of `repository_dispatch` is of the commit and the branch its `client_payload.git` names (`sha`, `ref`), as Vercel
sends them. Without a `ref`, the branch is the one of the open pull request of the commit, else the default one when the
checkout says that it holds the commit; else a job that signs in asks Probara, and with a token you set
`PROBARA_BRANCH`.

> Whoever can send a `repository_dispatch` chooses its whole payload: the commit, the branch and the address. A workflow
> that opens an address of the payload must not send builds of a branch whose builds are baselines, or anybody who can
> send the event chooses what your next screenshots are compared with. Use `deployment_status` for it.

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

The command finalizes every build of the run, whatever its name, and logs each one.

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

## Turborepo and Nx

When a cache can skip the tests, save the screenshots and send them at the end:
[cached pipelines](cached-pipelines.md).

## Merge queue

Run the workflow on `merge_group` too:

```yaml
on:
  pull_request:
  merge_group:
```

Nothing else is needed: the build is of the commit of the queue, compared with the branch it merges
into, and names the pull request of the queue branch. GitHub names only the last pull request of a
group. When your workflow knows the others, give them all, and the changes accepted in each one count.
Set the variable only on `merge_group`: without a token, Probara refuses it on any other event.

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

A reporter does not fail the run because of Probara Snap, unless `snapFailOnUploadFailure`
(`PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE=true`) is on: the tests keep their results, and the run exits with an error that says why.
The commands do exit 1, so a job that sends nothing is seen. To let it pass:

```bash
probara snap upload screenshots --ignore-upload-failures
```

To fail a job on visual changes, wait for the build with
[`probara snap wait --fail-on-changes`](../commands.md#probara-snap-wait).
