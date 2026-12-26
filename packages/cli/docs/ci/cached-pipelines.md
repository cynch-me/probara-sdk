# Probara Snap in a cached pipeline

Turborepo and Nx skip the tests of a package that did not change, and restore the files its last run wrote. A
reporter that sends its screenshots itself then sends nothing, and the build looks as if they had been removed.

Save the screenshots in a folder instead, cache the folder, and send every folder at the end. The tests need no
token, and each commit gets a whole build, whatever ran.

1. Set `PROBARA_SNAP_OUTPUT` (`snapOutput`) to a folder. The reporters for Playwright, Vitest, Cypress and
   Storybook then write each image there, with a `.probara.json` that holds the rest: the name, the test, the
   tags, the options, the ARIA snapshot and the trace. Each build name and each shard has a
   folder of its own there. A run replaces its own build and shard alone, since the others may come from the cache, and
   logs what another run left beside them. Remove the folder before the tests after you rename a build or change the
   number of shards.
2. Declare the folder as an output of the task, and the variable as one of its inputs.
3. Send the folders with [`probara snap upload`](../commands.md#probara-snap-upload), in a step that is not cached.

Give each package its own `snapBuildName`, so each one is a build of its own. Packages with the same name share one.
Leave the folder out of git: the cache would take it for a source file.

## Turborepo

The task of every package, in `package.json`:

```json
{
  "name": "shop",
  "scripts": {
    "test:visual": "playwright test"
  }
}
```

`turbo.json`, at the root:

```json
{
  "$schema": "https://turborepo.com/schema.json",
  "tasks": {
    "test:visual": {
      "dependsOn": ["^build"],
      "env": ["PROBARA_SNAP_OUTPUT"],
      "outputs": [".probara-snap/**"]
    }
  }
}
```

Turborepo hides from a task the variables `env` does not name. The folder is relative to each package, where
its tests run.

## The job

```yaml
jobs:
  visual:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: npm ci
      - run: npx turbo run test:visual
        env:
          PROBARA_SNAP_OUTPUT: .probara-snap
      - run: npx @probara/cli snap upload packages/*/.probara-snap
        if: always()
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
```

The commit, the branch and the pull request are the ones of this job, not the ones of the run that filled the
cache. A reference branch, a reference commit or a base branch the run saved is kept, unless the command names another. With `if: always()`, the screenshots are sent when a test fails too.

## Nx

`nx.json`, for a target of that name in every project:

```json
{
  "targetDefaults": {
    "test-visual": {
      "cache": true,
      "inputs": ["default", "^default", { "env": "PROBARA_SNAP_OUTPUT" }],
      "outputs": ["{projectRoot}/.probara-snap"]
    }
  }
}
```

The job is the one above with `npx nx run-many -t test-visual`. Run all the projects, not `nx affected`: the ones
that did not change come from the cache, and one that is left out has no folder to send.

## Without a reporter

The helpers of `@probara/playwright-reporter` save in the folder from a plain script too
([a script without tests](https://github.com/cynch-me/probara-sdk/blob/main/packages/playwright-reporter/docs/snap.md#a-script-without-tests)).
A tool of your own calls `uploadSnapScreenshots` of `@probara/core` with `output`.
