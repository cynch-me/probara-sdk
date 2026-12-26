# Quarantine

A test quarantined in Probara still runs and is still reported, but its failure no longer fails the
job. You quarantine a test by hand, in **Stability**. A project can also turn on automatic
quarantine, which covers flaky tests only and shows as `quarantined automatically`.

The CLI reads that list when a test failed, and decides the exit code.

With several repositories in one project, a test quarantined automatically in one of them still fails
the job in the others. The repository comes from the CI or from git; `--repository` sets it.

## Two ways to use it

**Wrap the test command** with [`probara run`](commands.md#probara-run). It runs the command, sends
the report the command writes, and exits:

```bash
probara run --junit test-reports/junit.xml -- pytest --junitxml=test-reports/junit.xml
```

<!-- output: quarantine -->

```text
$ probara run --junit test-reports/junit.xml -- pytest --junitxml=test-reports/junit.xml
[probara] test-reports/junit.xml: generic, 2 results
[probara] Results: 2 (1 passed, 1 failed, 0 skipped, 0 blocked)
[probara] Project: SHOP
[probara] Run: new run "Automated run 2026-09-29 14:05 UTC"
[probara] Base URL: https://app.probara.net
[probara] Missing cases: created
[probara] Attachments: on
[probara] Recorded 2 results (1 new case, 0 unmatched) in R-1 (closed): https://app.probara.net/projects/SHOP/runs/R-1
[probara] 1 failure is quarantined in Probara:
[probara]   - Cart > pays by card (SHOP-41): flaky, quarantined automatically, https://app.probara.net/projects/SHOP?case=SHOP-41
[probara] Exit code 0 instead of 1: only quarantined tests failed
```

**Or import the report** in a later step with `--fail-on-failed-tests`. The step of the tests must
not fail the job then: the import decides.

```bash
pytest --junitxml=test-reports/junit.xml || true
probara import junit junit.xml --fail-on-failed-tests # exit 3
```

Prefer `probara run`: it knows the exit code of the command, so it sees a crash that left a good
report behind. `|| true` hides it, unless you give the import that exit code:

```bash
export PROBARA_TEST_EXIT_CODE=0
pytest --junitxml=test-reports/junit.xml || PROBARA_TEST_EXIT_CODE=$?
probara import junit junit.xml
```

With `PROBARA_TEST_EXIT_CODE` (or `--test-exit-code`) the import decides as `probara run` does and
ends with the code of the tests instead of 3. A code that is not 0 with no failure in the report is
kept.

Playwright, Jest, Vitest and Cucumber need neither: their Probara reporters set the exit code
themselves. Cypress lets no plugin do that, so its reporter needs the wrapper without any report:

```bash
probara run -- npx cypress run
```

## When the exit code becomes 0

All of these must hold:

- The project uses quarantine, and Probara answered with its quarantined tests.
- Every test whose last attempt failed is quarantined.
- Nothing failed outside the tests ([below](#what-is-never-excused)).
- Probara recorded the results. A failure nobody can see in Probara is never hidden.

Otherwise the exit code is the original one: the command's for `probara run` and with
`--test-exit-code`, 3 for an import with `--fail-on-failed-tests` (1 when the results could not be
sent). `probara run` never fails a command that passed: when Probara is out of reach, it warns and
exits with the command's code.

A test matches by its automation key or its linked case. When Probara quarantined one combination of its
parameters, only that combination matches, and never a narrower or a wider one: a test quarantined for
`browser: chrome` still fails the job for `browser: chrome, locale: en`. A combination you set to never
quarantine always fails it. Parameters the case does not declare do not count.

## What is never excused

- A hook, a suite or a file that failed to run, a collection error, an unhandled error, a testcase
  without a name, and a report that counts more failures than it lists.
- For `probara run`: a report that was there before the command and was not written again, and a
  signal.
- For `probara run` and `--test-exit-code`: a missing, empty or cut report; a command that failed
  although no test did; a crash, or an exit code from 126 up; and an exit code the tool of the
  report does not use for failed tests. pytest, Jest, Vitest, Playwright, gotestsum and Maven
  Surefire use 1, Bazel 3 and Xcode 65; other reports accept any. `--failed-tests-exit-code` names
  the code of a script that changes it.
- For `probara run`: Probara Snap screenshots that the `snapFailOnUploadFailure` of a reporter requires and that
  were not sent. An import with `--test-exit-code` does not hear of them.

What a tool does not write in its report cannot be seen in it: a coverage threshold that failed with
the same exit code as the tests, an RSpec error outside the examples, or a build step in the same
script. Wrap one test command, and run the other checks in their own step.

## New tests

A project can repeat the tests it does not know yet, so a flaky one shows before it is merged. With
`--repeat-command`, `probara run` does it for any tool that writes JUnit
([the command of each tool](junit.md#repeat-new-tests)). A new test that never passed fails the job.

## Options

| To                                     | Do                                                                   |
| -------------------------------------- | -------------------------------------------------------------------- |
| Turn quarantine off for one command    | `--quarantine off`, or `PROBARA_QUARANTINE=0`                        |
| See what it would do, and send results | `--quarantine dry-run`, or `PROBARA_QUARANTINE=dry-run`              |
| Exit as it says, and send nothing      | `--dry-run`, with the token and the project set                      |
| Read the decision from a script        | `--summary-file summary.json`: `summary.quarantine` has the decision |
| Accept that no report file was written | `--allow-empty` on an import                                         |

`summary.quarantine.status` is `excused`, `blocked`, `dry_run`, `off` or `unavailable`, next to the
`quarantined` and `blocking` tests, the `otherFailures`, and `originalExitCode` and `exitCode`. Each test
has its `title`, its `automationKey`, the message of its `error`, the `caseDisplayId` of its case with the
`url` of its page in Probara, and its `file`, with the `line` when the report has it (PHPUnit, GoogleTest,
pytest's `xunit1`, Cucumber).

`summary.failedTests` lists every test that failed in the end and that Probara recorded, whether or not
the job uses quarantine. It has the same fields, and `quarantined`:

```json
{
  "title": "Cart > ships",
  "file": "tests/CartTest.php",
  "line": 14,
  "automationKey": "Cart > ships",
  "caseDisplayId": "SHOP-42",
  "url": "https://app.probara.net/projects/SHOP?case=SHOP-42",
  "error": "ships broke",
  "quarantined": false
}
```

A `--dry-run` that asks for quarantine writes `quarantine` and `failedTests` at the root of the document.
Nothing was recorded, so `caseDisplayId` and `url` are there only for a test linked by its case ID and for
one in the quarantine list. The credential of a fork cannot read the cases of its run: the same applies.

## Matrix jobs: set the variant

Probara compares the results of one commit to tell a flaky test from a broken one. The legs of a
matrix are not the same run twice: a test that fails on Windows and passes on Linux is not flaky.
Name each leg with `--variant` or `PROBARA_VARIANT`, so its tests have their own history and their
own quarantine:

```yaml
jobs:
  test:
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, windows-latest]
        python: ['3.12', '3.13']
    runs-on: ${{ matrix.os }}
    env:
      PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
      PROBARA_PROJECT: SHOP
      PROBARA_VARIANT: ${{ matrix.os }}-py${{ matrix.python }}
    steps:
      - uses: actions/checkout@v5
      - run: npx @probara/cli run --junit test-reports/junit.xml -- pytest
          --junitxml=test-reports/junit.xml
```

Without a variant, Probara still compares two reports of one CI attempt only when they come from the
same machine: the CLI sends the identifier the CI gives the job (`--machine` or `PROBARA_MACHINE`
replace it).

## See also

- [Exit codes](exit-codes.md)
- [`probara run`](commands.md#probara-run)
- [JUnit formats](junit.md)
