# Contributor and agent guidelines

`probara-sdk` is the open-source toolkit for reporting automated test results to
[Probara](https://probara.net), and for capturing bugs in the browser for Probara Vis
(`@probara/vis-capture` and `@probara/vis`, browser code only), and for error monitoring
(`@probara/browser`, `@probara/angular`, `@probara/node`, and the bundler plugins for source maps).
It is a pnpm workspace:

| Package                        | Location                        | Role                                                           |
| ------------------------------ | ------------------------------- | -------------------------------------------------------------- |
| `@probara/core`                | `packages/core/`                | Everything about reporting: config, keys, limits, HTTP, runs   |
| `@probara/cli`                 | `packages/cli/`                 | The `probara` command: JUnit XML import, `run create`/`close`  |
| `@probara/playwright-reporter` | `packages/playwright-reporter/` | The Playwright reporter                                        |
| `@probara/jest-reporter`       | `packages/jest-reporter/`       | The Jest reporter                                              |
| `@probara/cypress-reporter`    | `packages/cypress-reporter/`    | The Cypress reporter                                           |
| `@probara/cucumber-reporter`   | `packages/cucumber-reporter/`   | The Cucumber formatter                                         |
| `@probara/vitest-reporter`     | `packages/vitest-reporter/`     | The Vitest reporter                                            |
| `@probara/storybook`           | `packages/storybook/`           | Probara Snap for Storybook: every story, in every mode         |
| `@probara/vis-capture`         | `packages/vis-capture/`         | Probara Vis browser capture: console, redaction, sanitizers    |
| `@probara/vis`                 | `packages/vis/`                 | Probara Vis browser SDK: recorder, metadata API, auto-blur     |
| `@probara/browser`             | `packages/browser/`             | Error monitoring for the browser, on the capture Vis shares    |
| `@probara/angular`             | `packages/angular/`             | Error monitoring for Angular, on top of `@probara/browser`     |
| `@probara/node`                | `packages/node/`                | Error monitoring for Node.js, with Express and Hono middleware |
| `@probara/error-core`          | `packages/error-core/`          | Private: the platform-neutral error SDK core, bundled in       |
| `@probara/vite-plugin`         | `packages/vite-plugin/`         | Vite plugin: debug IDs, release and source map upload          |
| `@probara/webpack-plugin`      | `packages/webpack-plugin/`      | webpack plugin: debug IDs, release and source map upload       |
| `@probara/esbuild-plugin`      | `packages/esbuild-plugin/`      | esbuild plugin: debug IDs, release and source map upload       |
| `@probara/rollup-plugin`       | `packages/rollup-plugin/`       | Rollup plugin: debug IDs, release and source map upload        |
| `@probara/bundler-plugin-core` | `packages/bundler-plugin-core/` | Private: the shared build step of the bundler plugins          |
| `@probara/test-support`        | `packages/test-support/`        | Private: the fake Probara and the docs harness helpers         |
| Agent skills                   | `skills/`                       | What users install with `npx skills add`: Snap setup, review   |

Adapters (the CLI, and the Playwright, Jest, Cypress, Vitest and Cucumber reporters) build on `@probara/core` and
only translate their source into core results. Anything two adapters would both need belongs in
core. The long form of these rules is [`CONTRIBUTING.md`](CONTRIBUTING.md); the user docs start at
[`packages/cli/README.md`](packages/cli/README.md),
[`packages/playwright-reporter/README.md`](packages/playwright-reporter/README.md),
[`packages/jest-reporter/README.md`](packages/jest-reporter/README.md),
[`packages/cypress-reporter/README.md`](packages/cypress-reporter/README.md) and
[`packages/vitest-reporter/README.md`](packages/vitest-reporter/README.md) and
[`packages/cucumber-reporter/README.md`](packages/cucumber-reporter/README.md).

## Rules

- **Strict TDD.** Every behavior change starts with a failing test (`red → green → triangulate →
refactor`). Assert behavior a caller can observe, never implementation details.
- **API types are generated** from the published OpenAPI (`pnpm --filter @probara/core
generate:api`). Never hand-edit `packages/core/src/generated/`, and never depend on Probara's
  private packages.
- **Zero runtime dependencies** in `@probara/core` unless a dependency is clearly worth its weight.
- **Never break the test run.** Reporting failures are logged and returned in a summary; they
  never throw into the test framework.
- **Never log secrets.** The API token must not appear in logs, errors or summaries.
- **Docs are tested.** `packages/cli/test/docs/` runs every documented command line, help
  block, output block and XML example against the real CLI, checks the options table against
  `src/options.ts`, and resolves every link. `packages/playwright-reporter/test/docs/` runs every
  config, test file, output, sent and files block and CI command line against the real reporter
  in a real `playwright test`, and checks the options tables against the reporter's types;
  `packages/jest-reporter/test/docs/` does the same in a real `jest`, and
  `packages/vitest-reporter/test/docs/` in a real `vitest`, and `packages/cucumber-reporter/test/docs/` in a real `cucumber-js`. Change the docs with the behavior
  ([docs are tested](CONTRIBUTING.md#docs-are-tested)). `packages/cli/test/docs/skills.test.ts` checks
  `skills/` too: every option, command, variable and MCP operation a skill names exists. Its list of
  operations is a copy of the server's: update it when the server changes.
- **Fixtures are tool output.** Never hand-edit `packages/cli/test/fixtures/`; regenerate a
  dialect with `packages/cli/test/fixtures/<dialect>/generate.sh`
  ([JUnit fixtures](CONTRIBUTING.md#junit-fixtures)).
- **Releases are automated.** A user-visible change adds a changeset (`pnpm changeset`); never
  bump a version, edit a `CHANGELOG.md`, tag or publish by hand ([releases](CONTRIBUTING.md#releases)).
- English everywhere; Conventional Commits (`feat`, `fix`, `docs`, `chore`, `refactor`, `test`).

## Commands

Set up, test (one file too), typecheck, lint, format, build and `sync-version`: the one list is
[`CONTRIBUTING.md` › Set up](CONTRIBUTING.md#set-up).
