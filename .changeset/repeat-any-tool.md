---
'@probara/cli': minor
---

`probara run --repeat-command <command>` repeats the new tests of any tool that writes JUnit, when the
project does so. The command runs one test: `{id}`, `{name}`, `{class}` and `{file}` stand for the test, and
`{report}` for the JUnit file to write, such as `pytest "{id}" --junitxml={report}`. No shell reads the name
of a test. `--repeat-exclude <pattern>` leaves tests out.
