---
'@probara/cli': minor
---

`probara run -- <command>` runs a test command and exits 0 when it failed only because of tests
quarantined in Probara. It reads the JUnit, Cucumber, Bazel or Xcode reports the command wrote; a stale,
missing, empty or cut report, a failure outside the tests, a signal, or Probara out of reach keep the
exit code of the command. The imports apply the same rules with `--fail-on-failed-tests`.

New commands: `probara import bazel` (build event files, JSON or binary), `probara import xcresult`
(Xcode result bundles, or the JSON of `xcresulttool`), `probara validate junit` and
`probara validate bazel`, which also warn about a timestamp in the future or over an hour, 24 hours or
30 days old. A JUnit test is dated by its own `timestamp`, else by that of its suite or of the report. New flags:
`--quarantine`, `--variant`, `--codeowners`, `--machine`, `--repository`, `--commit-author`,
`--pull-request-number`, `--pull-request-url`, `--workflow`, `--job`, `--job-url`, `--ci-run-id`, `--allow-empty`,
`--summary-file` and, for the imports, `--test-exit-code`: the exit code of the test command, so that a
crash its report does not show still fails the job.

The summary of `--json` and `--summary-file` lists the failed tests in `summary.failedTests`, each with
the `caseDisplayId` of its case and the `url` of its page.

`--dry-run` now exits as quarantine says, in `probara run` and in the imports with
`--fail-on-failed-tests`, and still sends nothing. The Probara reporters of a command under
`probara run --dry-run` send nothing either.

A test a report ran several times (Surefire, Playwright, gotestsum reruns) now has one result per
attempt, instead of one with a note.

The code owners of a test of Bazel without a file are those of the package of its target, and a test of
`swift test` or of an Xcode result bundle is sent with the `.swift` file of the checkout that declares it.
