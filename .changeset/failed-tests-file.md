---
'@probara/core': minor
'@probara/cli': minor
---

Each failed test of the summary (`summary.failedTests`, and the tests of `summary.quarantine`) has its
`file`, from the root of the repository, and the `line` it begins at when the report has it: PHPUnit,
GoogleTest, pytest's `xunit1` and Cucumber.
