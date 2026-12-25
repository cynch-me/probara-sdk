# Security policy

## Supported versions

Security fixes go to the latest release of each package; while they are 0.x, only the latest minor
version is supported.

| Package                        | Supported      |
| ------------------------------ | -------------- |
| `@probara/cli`                 | latest release |
| `@probara/core`                | latest release |
| `@probara/playwright-reporter` | latest release |
| `@probara/jest-reporter`       | latest release |
| `@probara/cypress-reporter`    | latest release |
| `@probara/cucumber-reporter`   | latest release |
| `@probara/vitest-reporter`     | latest release |
| `@probara/storybook`           | latest release |
| `@probara/vis-capture`         | latest release |

## Reporting a vulnerability

Report it privately by email to the maintainer, **gustavo@cynch.me**. Do not open a public issue
or pull request for it.

Please include:

- the package and version (or commit) affected,
- what an attacker can do, and the steps or a proof of concept to reproduce it,
- whether it is already known or disclosed anywhere.

You will get a reply by email. The fix is prepared privately, then released with a note in the
package's changelog; you are credited unless you prefer not to be.

## How the tools handle the API token

Each promise below names the tests that prove it.

- The `probara` command reads the token from the `PROBARA_API_TOKEN` environment variable only.
  There is no `--token` flag (a command line shows up in process lists and CI logs) and no config
  file (which could be committed by mistake). `@probara/core` and the Playwright, Jest, Cypress and
  Vitest reporters take it as the `apiToken` option or the same variable, so code can read it from
  its own secret store; the reporters' docs keep it out of `playwright.config`, the Jest config,
  `cypress.config` and the Vitest config, which are committed. Proven by
  [`import-junit.test.ts`][cli-import] (no `--token` flag; exit 2 without the variable, even with
  every other setting given).
- It is sent only in the `Authorization` header, only to the configured base URL
  (`https://app.probara.net` by default), uploads included. Proven by
  [`client.test.ts`][core-client] (the headers of each request) and [`token.test.ts`][cli-token]
  (every request of an import with attachments goes to the base URL).
- Every log line, error message, `--json` document and dry-run line is redacted against it,
  server messages that echo it included. Proven by [`token.test.ts`][cli-token] (a server error
  echoing it, in stderr, stdout and `--json`; a report holding it, in the dry run),
  [`client.test.ts`][core-client], [`reporter.test.ts`][core-reporter],
  [`create-run.test.ts`][core-create] and [`close-run.test.ts`][core-close] (logs, errors and
  summaries, with the server echoing it). Every run with a token in
  [`import-junit.test.ts`][cli-import] and [`run-commands.test.ts`][cli-run] also checks that no
  output holds the token.
- Configuration errors name the variable at fault, never its value. Proven by
  [`config.test.ts`][core-config] (no reason, problem or warning echoes it) and
  [`import-junit.test.ts`][cli-import] (a `--token` value is not echoed).

[cli-import]: packages/cli/test/import-junit.test.ts
[cli-run]: packages/cli/test/run-commands.test.ts
[cli-token]: packages/cli/test/token.test.ts
[core-client]: packages/core/src/client.test.ts
[core-reporter]: packages/core/src/reporter.test.ts
[core-create]: packages/core/src/create-run.test.ts
[core-close]: packages/core/src/close-run.test.ts
[core-config]: packages/core/src/config.test.ts

What you can do:

- Keep the token in your CI's secret store, never in the repository or a pipeline file.
- Use an app token, created from the card of the tool in **Integrations**: **JUnit XML** for the
  CLI ([get a token](packages/cli/docs/configuration.md#get-a-token)), **Playwright** for the
  Playwright reporter ([get a token](packages/playwright-reporter/docs/configuration.md#get-a-token)),
  **Jest** for the Jest reporter
  ([get a token](packages/jest-reporter/docs/configuration.md#get-a-token)), **Cypress** for the
  Cypress reporter
  ([get a token](packages/cypress-reporter/docs/configuration.md#get-a-token)), **Vitest** for the
  Vitest reporter
  ([get a token](packages/vitest-reporter/docs/configuration.md#get-a-token)). It can only report
  (create automated runs, send reports, upload result attachments, close runs, and read the case
  keys of a run), and it is not tied to a person, so nobody's own access is exposed with it. It
  keeps working when the person who created it leaves, so revoke it from the same card and create a
  new one when it may have leaked, or when someone who could read it leaves.
- Do not hand secrets to builds of pull requests from forks: each CI guide of the
  [CLI](packages/cli/README.md#documentation), of the
  [Playwright reporter](packages/playwright-reporter/README.md#documentation), of the
  [Jest reporter](packages/jest-reporter/README.md#documentation) and of the
  [Vitest reporter](packages/vitest-reporter/README.md#documentation) shows how to skip reporting
  there instead; the [Cypress reporter](packages/cypress-reporter/docs/configuration.md#turn-reporting-off)
  reports nothing without a token, so a fork build needs none.

## What the tools send

To the base URL, and nowhere else (no telemetry, no update checks):

- The run: its name, tags, environment, milestone and configurations, and its source: branch,
  commit and CI build URL, read from the CI's variables.
- Each result: status, title, automation key and suite path (built from test names, class names
  and file paths relative to the working directory), case ids, duration, execution time, and
  notes: failure messages and stack traces, which can hold file paths and values from assertions.
- Attachments: the files the reports reference, and each test's output with `--attach-output`;
  with the Playwright reporter, each attempt's files (screenshots, videos, traces, attached files),
  and its stdout and stderr with `captureOutput`.
- With the Playwright reporter: the steps of each attempt, and the parameters, tags, fields and
  steps its `probara.*` calls declare.
- With the Jest reporter: each attempt's steps, attachments, links, parameters, tags and fields
  from its `probara.*` calls, and its console output with `captureOutput`; with `runCasesOnly`, it
  also reads the automation keys and case ids of the run it takes the tests from.
- With the Vitest reporter: the same as the Jest reporter, and each attempt's files of
  `context.annotate()` and failure screenshots of browser mode.
- A `User-Agent` naming the tool and Node.js versions, such as
  `probara-cli/0.2.0 probara-core/0.2.0 node/22.12.0`.

Review what a report holds with `probara import junit <files> --dry-run --json` before sending it;
for the Playwright, Jest and Vitest reporters, write a results file with reporting off and run
`probara import results <file> --dry-run --json` (check what would be sent with the
[Playwright reporter](packages/playwright-reporter/docs/debugging.md#check-what-would-be-sent),
the [Jest reporter](packages/jest-reporter/docs/debugging.md#check-what-would-be-sent) or the
[Vitest reporter](packages/vitest-reporter/docs/debugging.md#check-what-would-be-sent)).
