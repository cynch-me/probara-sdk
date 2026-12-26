<a id="top"></a>

<p align="center">
  <a href="https://probara.net">
    <img src=".github/assets/hero-dark.svg" alt="Probara SDK: send every automated test result to Probara, from any framework, any CI." width="100%">
  </a>
</p>

<p align="center">
  <a href="https://github.com/cynch-me/probara-sdk/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/cynch-me/probara-sdk/release.yml?branch=main&style=flat-square&label=CI&logo=githubactions&logoColor=white" alt="CI status"></a>
  <a href="https://www.npmjs.com/package/@probara/cli"><img src="https://img.shields.io/npm/v/@probara/cli?style=flat-square&color=5b3fd6&label=%40probara%2Fcli&logo=npm" alt="@probara/cli on npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-5b3fd6?style=flat-square" alt="License: Apache-2.0"></a>
  <a href=".nvmrc"><img src="https://img.shields.io/badge/node-%3E%3D22.12-5b3fd6?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22.12 or later"></a>
  <a href="tsconfig.base.json"><img src="https://img.shields.io/badge/TypeScript-strict-5b3fd6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript, strict"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-5b3fd6?style=flat-square" alt="Pull requests welcome"></a>
</p>

<p align="center">
  <a href="https://probara.net"><b>Website</b></a>
  ·
  <a href="https://docs.probara.net"><b>Probara docs</b></a>
  ·
  <a href="#quick-start"><b>Quick start</b></a>
  ·
  <a href="#packages"><b>Packages</b></a>
  ·
  <a href="#ci-guides"><b>CI guides</b></a>
  ·
  <a href="https://docs.probara.net/openapi/v1.json"><b>API reference</b></a>
  ·
  <a href="#contributing"><b>Contributing</b></a>
</p>

<br>

**Probara SDK** sends your automated test results to [Probara](https://probara.net), from any
framework and any CI. Every result lands in a Probara run, linked to its test case by an automation
key. Missing cases are created, and the run closes once every result is in. It also holds
`@probara/vis-capture`, the browser capture engine of Probara Vis (console, redaction and the
diagnostics format of a bug capture), `@probara/vis`, the browser SDK a site embeds for recording
links, automatic blur and custom metadata, `@probara/browser`, error monitoring for the browser
that shares one capture with Vis, `@probara/angular` and `@probara/node`, error monitoring for
Angular apps and Node.js servers, and the CLI uploads a Playwright recording and its trace
as a Vis (`probara vis create`) and the source maps of error monitoring (`probara sourcemaps`). Open source, under Apache 2.0.

<p align="center">
  <img src=".github/assets/demo.svg" alt="A terminal runs probara import junit junit.xml: 10 results (7 passed, 2 failed, 1 skipped) are recorded in run R-1, which is closed, with a link to the run." width="100%">
</p>

## Why Probara SDK

<table>
  <tr>
    <td width="33%" valign="top">
      <b>🛡️ Never breaks your tests</b><br>
      The reporters never throw into Playwright, Jest, Cypress or Vitest and never change their exit
      code. The CLI fails a step on a reporting problem, never on a failed test.
    </td>
    <td width="33%" valign="top">
      <b>🔐 The token stays secret</b><br>
      The CLI and the reporters read it from the environment only (there is no
      <code>--token</code> flag), and every log line, error and summary is redacted against it.
    </td>
    <td width="33%" valign="top">
      <b>🔗 Results find their cases</b><br>
      A stable automation key, or a case id such as <code>SHOP-12</code> in the name, links each
      test to its case. Missing cases are created.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <b>🔁 Every attempt counts</b><br>
      The reporters send one result per attempt, retries included, with its steps, errors and
      attachments, Playwright's screenshots and traces too.
    </td>
    <td width="33%" valign="top">
      <b>🧩 One run for every shard</b><br>
      Sharded CI jobs report into one run: <code>probara run create</code> before the shards,
      <code>probara run close</code> after the last one.
    </td>
    <td width="33%" valign="top">
      <b>📦 Nothing gets lost</b><br>
      Results are sent in chunks, with retries and timeouts. What a reporter could not send can be
      kept in a file and sent later with <code>probara import results</code>.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <b>🧪 Any JUnit XML</b><br>
      The CLI detects the dialect of Jest, pytest, Playwright, Maven Surefire, gotestsum, Cypress and
      Vitest per file, and reads any other JUnit report.
    </td>
    <td width="33%" valign="top">
      <b>🚀 Any CI</b><br>
      Ready-made guides for GitHub Actions, GitLab CI, CircleCI, Azure Pipelines, Bitbucket
      Pipelines, Buildkite and Jenkins.
    </td>
    <td width="33%" valign="top">
      <b>🪶 Light by design</b><br>
      <code>@probara/core</code> has no runtime dependencies. Adapters only translate their source
      into core results.
    </td>
  </tr>
</table>

## Quick start

Every path needs a Probara app token, created from the card of your tool in **Integrations**, and
the code of the project to report into (such as `SHOP`). Reporting from CI needs a paid plan.

<details open>
<summary><b>CLI</b>: import JUnit XML from any framework</summary>

<br>

Keep the token in the environment:

```bash
export PROBARA_API_TOKEN="probara_app_your_token"
export PROBARA_PROJECT=SHOP
```

Check what would be sent (a dry run needs no token and sends nothing), then import the report:

```bash
probara import junit junit.xml --dry-run
probara import junit junit.xml
```

Without installing, run `npx @probara/cli` instead of `probara`.
**[Read the CLI guide →](packages/cli/README.md)**

</details>

<details>
<summary><b>Playwright</b>: a reporter that sends every attempt</summary>

<br>

```bash
npm i -D @probara/playwright-reporter
```

Add the reporter next to the one you read in the terminal:

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  reporter: [['list'], ['@probara/playwright-reporter', { projectId: 'SHOP' }]],
});
```

Run your tests with `PROBARA_API_TOKEN` in the environment. Without a token the reporter stays off
and quiet. **[Read the Playwright guide →](packages/playwright-reporter/README.md)**

</details>

<details>
<summary><b>Jest</b>: a reporter that sends every attempt</summary>

<br>

```bash
npm install --save-dev @probara/jest-reporter
```

Add the reporter after `default`, the one you read in the terminal:

```js
// jest.config.js
module.exports = {
  reporters: ['default', ['@probara/jest-reporter', { projectId: 'SHOP' }]],
};
```

Run your tests with `PROBARA_API_TOKEN` in the environment. Without a token the reporter stays off
and quiet. **[Read the Jest guide →](packages/jest-reporter/README.md)**

</details>

<details>
<summary><b>Vitest</b>: a reporter that sends every attempt</summary>

<br>

```bash
npm install --save-dev @probara/vitest-reporter
```

Add the reporter after `default`, the one you read in the terminal:

```ts
// vitest.config.mts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    reporters: ['default', ['@probara/vitest-reporter', { projectId: 'SHOP' }]],
  },
});
```

Run your tests with `PROBARA_API_TOKEN` in the environment. Without a token nothing is sent, and
the tests run as usual. **[Read the Vitest guide →](packages/vitest-reporter/README.md)**

</details>

## How it works

<p align="center">
  <img src=".github/assets/how-it-works-dark.svg" alt="JUnit XML, Playwright and Jest results go through @probara/cli, @probara/playwright-reporter and @probara/jest-reporter into @probara/core, then into a Probara run whose cases are matched or created and which is closed." width="100%">
</p>

Each adapter turns its source into core results: the CLI parses JUnit XML, and the reporters
listen to Playwright, Jest, Cypress and Vitest. `@probara/core` builds the automation key, keeps
every field inside the API limits, sends the results in chunks with retries, and closes the run.
Anything two adapters would both need belongs in core, so every adapter links tests to the same
cases.

## Packages

| Package                                                                  | Version                                                 | What it is                                                                  |
| ------------------------------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------- |
| [`@probara/cli`](packages/cli/README.md)                                 | [![cli][cli-v]][cli-n]                                  | The `probara` command: imports JUnit XML from any CI, shared runs           |
| [`@probara/playwright-reporter`](packages/playwright-reporter/README.md) | [![pw][pw-v]][pw-n]                                     | A Playwright reporter that sends every attempt of a run to Probara          |
| [`@probara/jest-reporter`](packages/jest-reporter/README.md)             | [![jest][jest-v]][jest-n]                               | A Jest reporter that sends every attempt of a run to Probara                |
| [`@probara/cypress-reporter`](packages/cypress-reporter/README.md)       | [![cypress][cypress-v]][cypress-n]                      | A Cypress reporter that sends every attempt of a run to Probara             |
| [`@probara/cucumber-reporter`](packages/cucumber-reporter/README.md)     | [![cucumber][cucumber-v]][cucumber-n]                   | A Cucumber formatter that sends every scenario and step of a run to Probara |
| [`@probara/vitest-reporter`](packages/vitest-reporter/README.md)         | [![vitest][vitest-v]][vitest-n]                         | A Vitest reporter that sends every attempt of a run to Probara              |
| [`@probara/storybook`](packages/storybook/README.md)                     | [![storybook][storybook-v]][storybook-n]                | Probara Snap for Storybook: a screenshot of every story, in every mode      |
| [`@probara/core`](packages/core/README.md)                               | [![core][core-v]][core-n]                               | Config, automation keys, input limits, HTTP with retries, report session    |
| [`@probara/vis-capture`](packages/vis-capture/README.md)                 | [![vis][vis-v]][vis-n]                                  | The browser capture engine of Probara Vis: console, redaction, sanitizers   |
| [`@probara/vis`](packages/vis/README.md)                                 | [![vis-sdk][vis-sdk-v]][vis-sdk-n]                      | The Probara Vis browser SDK: in-page recorder, auto-blur, custom metadata   |
| [`@probara/browser`](packages/browser/README.md)                         | [![browser][browser-v]][browser-n]                      | Error monitoring for the browser: errors, breadcrumbs, context and replay   |
| [`@probara/angular`](packages/angular/README.md)                         | [![angular][angular-v]][angular-n]                      | Error monitoring for Angular: ErrorHandler, routes and HttpClient failures  |
| [`@probara/node`](packages/node/README.md)                               | [![node][node-v]][node-n]                               | Error monitoring for Node.js: process errors, Express and Hono middleware   |
| [`@probara/vite-plugin`](packages/vite-plugin/README.md)                 | [![vite-plugin][vite-plugin-v]][vite-plugin-n]          | Vite plugin that injects debug IDs and uploads source maps                  |
| [`@probara/webpack-plugin`](packages/webpack-plugin/README.md)           | [![webpack-plugin][webpack-plugin-v]][webpack-plugin-n] | webpack plugin that injects debug IDs and uploads source maps               |
| [`@probara/esbuild-plugin`](packages/esbuild-plugin/README.md)           | [![esbuild-plugin][esbuild-plugin-v]][esbuild-plugin-n] | esbuild plugin that injects debug IDs and uploads source maps               |
| [`@probara/rollup-plugin`](packages/rollup-plugin/README.md)             | [![rollup-plugin][rollup-plugin-v]][rollup-plugin-n]    | Rollup plugin that injects debug IDs and uploads source maps                |

Every package has its full documentation:
[CLI](packages/cli/README.md#documentation),
[Playwright reporter](packages/playwright-reporter/README.md#documentation),
[Jest reporter](packages/jest-reporter/README.md#documentation),
[Cypress reporter](packages/cypress-reporter/README.md#documentation),
[Vitest reporter](packages/vitest-reporter/README.md#documentation),
[Cucumber formatter](packages/cucumber-reporter/README.md#documentation), and
[core for adapter authors](packages/core/README.md#writing-an-adapter).

More framework reporters are on the way. Until then, any tool that writes JUnit XML reports
through the [CLI](packages/cli/README.md).

**Versioning.** Every package follows [semantic versioning](https://semver.org). Before 1.0, a
minor version can change options or output: pin the version in CI and read the upgrade guide
([CLI](packages/cli/docs/upgrade.md), [Playwright](packages/playwright-reporter/docs/upgrade.md),
[Jest](packages/jest-reporter/docs/upgrade.md), [Vitest](packages/vitest-reporter/docs/upgrade.md))
before you upgrade.

[vis-v]: https://img.shields.io/npm/v/@probara/vis-capture?style=flat-square&color=5b3fd6&label=npm
[vis-n]: https://www.npmjs.com/package/@probara/vis-capture
[vis-sdk-v]: https://img.shields.io/npm/v/@probara/vis?style=flat-square&color=5b3fd6&label=npm
[vis-sdk-n]: https://www.npmjs.com/package/@probara/vis
[browser-v]: https://img.shields.io/npm/v/@probara/browser?style=flat-square&color=5b3fd6&label=npm
[browser-n]: https://www.npmjs.com/package/@probara/browser
[angular-v]: https://img.shields.io/npm/v/@probara/angular?style=flat-square&color=5b3fd6&label=npm
[angular-n]: https://www.npmjs.com/package/@probara/angular
[node-v]: https://img.shields.io/npm/v/@probara/node?style=flat-square&color=5b3fd6&label=npm
[node-n]: https://www.npmjs.com/package/@probara/node
[vite-plugin-v]: https://img.shields.io/npm/v/@probara/vite-plugin?style=flat-square&color=5b3fd6&label=npm
[vite-plugin-n]: https://www.npmjs.com/package/@probara/vite-plugin
[webpack-plugin-v]: https://img.shields.io/npm/v/@probara/webpack-plugin?style=flat-square&color=5b3fd6&label=npm
[webpack-plugin-n]: https://www.npmjs.com/package/@probara/webpack-plugin
[esbuild-plugin-v]: https://img.shields.io/npm/v/@probara/esbuild-plugin?style=flat-square&color=5b3fd6&label=npm
[esbuild-plugin-n]: https://www.npmjs.com/package/@probara/esbuild-plugin
[rollup-plugin-v]: https://img.shields.io/npm/v/@probara/rollup-plugin?style=flat-square&color=5b3fd6&label=npm
[rollup-plugin-n]: https://www.npmjs.com/package/@probara/rollup-plugin
[cli-v]: https://img.shields.io/npm/v/@probara/cli?style=flat-square&color=5b3fd6&label=npm
[cli-n]: https://www.npmjs.com/package/@probara/cli
[pw-v]: https://img.shields.io/npm/v/@probara/playwright-reporter?style=flat-square&color=5b3fd6&label=npm
[pw-n]: https://www.npmjs.com/package/@probara/playwright-reporter
[jest-v]: https://img.shields.io/npm/v/@probara/jest-reporter?style=flat-square&color=5b3fd6&label=npm
[jest-n]: https://www.npmjs.com/package/@probara/jest-reporter
[cucumber-v]: https://img.shields.io/npm/v/@probara/cucumber-reporter?style=flat-square&color=5b3fd6&label=npm
[cucumber-n]: https://www.npmjs.com/package/@probara/cucumber-reporter
[cypress-v]: https://img.shields.io/npm/v/@probara/cypress-reporter?style=flat-square&color=5b3fd6&label=npm
[cypress-n]: https://www.npmjs.com/package/@probara/cypress-reporter
[vitest-v]: https://img.shields.io/npm/v/@probara/vitest-reporter?style=flat-square&color=5b3fd6&label=npm
[vitest-n]: https://www.npmjs.com/package/@probara/vitest-reporter
[storybook-v]: https://img.shields.io/npm/v/@probara/storybook?style=flat-square&color=5b3fd6&label=npm
[storybook-n]: https://www.npmjs.com/package/@probara/storybook
[core-v]: https://img.shields.io/npm/v/@probara/core?style=flat-square&color=5b3fd6&label=npm
[core-n]: https://www.npmjs.com/package/@probara/core

## CI guides

A complete job for every CI, per package:

| CI                  | CLI                                              | Playwright                                                       | Jest                                                       | Vitest                                                       |
| ------------------- | ------------------------------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------ |
| GitHub Actions      | [Guide](packages/cli/docs/ci/github-actions.md)  | [Guide](packages/playwright-reporter/docs/ci/github-actions.md)  | [Guide](packages/jest-reporter/docs/ci/github-actions.md)  | [Guide](packages/vitest-reporter/docs/ci/github-actions.md)  |
| GitLab CI           | [Guide](packages/cli/docs/ci/gitlab.md)          | [Guide](packages/playwright-reporter/docs/ci/gitlab.md)          | [Guide](packages/jest-reporter/docs/ci/gitlab.md)          | [Guide](packages/vitest-reporter/docs/ci/gitlab.md)          |
| CircleCI            | [Guide](packages/cli/docs/ci/circleci.md)        | [Guide](packages/playwright-reporter/docs/ci/circleci.md)        | [Guide](packages/jest-reporter/docs/ci/circleci.md)        | [Guide](packages/vitest-reporter/docs/ci/circleci.md)        |
| Azure Pipelines     | [Guide](packages/cli/docs/ci/azure-pipelines.md) | [Guide](packages/playwright-reporter/docs/ci/azure-pipelines.md) | [Guide](packages/jest-reporter/docs/ci/azure-pipelines.md) | [Guide](packages/vitest-reporter/docs/ci/azure-pipelines.md) |
| Bitbucket Pipelines | [Guide](packages/cli/docs/ci/bitbucket.md)       | [Guide](packages/playwright-reporter/docs/ci/bitbucket.md)       | [Guide](packages/jest-reporter/docs/ci/bitbucket.md)       | [Guide](packages/vitest-reporter/docs/ci/bitbucket.md)       |
| Buildkite           | [Guide](packages/cli/docs/ci/buildkite.md)       | [Guide](packages/playwright-reporter/docs/ci/buildkite.md)       | [Guide](packages/jest-reporter/docs/ci/buildkite.md)       | [Guide](packages/vitest-reporter/docs/ci/buildkite.md)       |
| Jenkins             | [Guide](packages/cli/docs/ci/jenkins.md)         | [Guide](packages/playwright-reporter/docs/ci/jenkins.md)         | [Guide](packages/jest-reporter/docs/ci/jenkins.md)         | [Guide](packages/vitest-reporter/docs/ci/jenkins.md)         |
| **Sharded runs**    | [Guide](packages/cli/docs/ci/sharding.md)        | [Guide](packages/playwright-reporter/docs/ci/sharding.md)        | [Guide](packages/jest-reporter/docs/ci/sharding.md)        | [Guide](packages/vitest-reporter/docs/ci/sharding.md)        |

## Agent skills

Skills teach a coding agent, such as Claude Code, Codex or Cursor, to work with
[Probara Snap](packages/cli/docs/ci/snap.md). Install them in your project:

```sh
npx skills add cynch-me/probara-sdk
```

| Skill                                                                  | What the agent does with it                                                                   |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [`probara-snap-setup`](skills/probara-snap-setup/SKILL.md)             | Adds visual tests to a project: package, stable captures, CI credentials, shards              |
| [`probara-snap-review`](skills/probara-snap-review/SKILL.md)           | Reviews the build of a pull request: looks at each change, comments, submits one review       |
| [`probara-snap-flaky`](skills/probara-snap-flaky/SKILL.md)             | Finds the unstable tests, and fixes, stabilizes, ignores or resolves each one                 |
| [`probara-snap-automations`](skills/probara-snap-automations/SKILL.md) | Builds a rule that posts, emails or asks for a review after a build, tests it and turns it on |

All but the first need the [MCP server of Probara](https://docs.probara.net/en/developers/mcp/) connected to the agent. Then ask
for it: _Review the visual changes of this pull request with probara-snap-review. I decide._

## Contributing

Contributions are welcome. The requirements, the set-up steps and every command are in
[`CONTRIBUTING.md`](CONTRIBUTING.md#set-up).

Before you change code, read [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`AGENTS.md`](AGENTS.md).
They cover strict TDD, the JUnit fixtures, the tested docs, generated API types, and never logging
secrets.

> [!IMPORTANT]
> Report vulnerabilities privately, as [`SECURITY.md`](SECURITY.md) explains. Never in a public
> issue.

## License

[Apache License 2.0](LICENSE).

<br>

<p align="center">
  <a href="https://probara.net"><img src=".github/assets/probara-mark.png" alt="Probara" width="72"></a>
</p>

<p align="center">
  <a href="https://probara.net">probara.net</a>
  ·
  <a href="https://docs.probara.net">Docs</a>
  ·
  <a href="https://www.npmjs.com/search?q=%40probara">npm</a>
  ·
  <a href="SECURITY.md">Security</a>
  ·
  <a href="#top">Back to top ↑</a>
</p>
