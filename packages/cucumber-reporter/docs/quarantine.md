# Quarantine and new tests

A scenario quarantined in Probara still runs and is still reported as failed, but it no longer fails the
job. You quarantine a test by hand, in **Stability**. A project can also turn on automatic quarantine,
which covers flaky tests only and shows as `quarantined automatically`.

With the formatter there is nothing to set up: it reads the list and corrects the exit
code of `npx cucumber-js`.

## What it looks like

With one quarantined failure and nothing else failing, the run exits 0:

```text
[probara] 1 failure is quarantined in Probara:
[probara]   - Cart > pays by card (SHOP-41): flaky, quarantined automatically, https://app.probara.net/projects/SHOP?case=SHOP-41
[probara] Exit code 0 instead of 1: only quarantined tests failed
```

The formatter does it when the process ends: Cucumber's own output still shows the scenario as failed.

## When the exit code becomes 0

All of these must hold:

- The project uses quarantine, and Probara answered with its quarantined tests.
- Every scenario that failed in the end is quarantined. A failed attempt that a retry fixed does not count.
- Nothing else failed ([below](#what-is-never-excused)).
- Probara recorded the results. A failure nobody can see in Probara is never hidden.

Otherwise the exit code stays the one of Cucumber. When Probara cannot be reached or refuses the token, one
warning says so and the failures fail the job as usual.

## What is never excused

- An undefined or pending step, a feature file that does not parse, a `BeforeAll` or
  `AfterAll` that failed, and a run `--fail-fast` cut short.
- A run with `--exit` or `--force-exit`: Cucumber leaves before the formatter can set the exit code.
- Another formatter that failed.
- A run started from code (`runCucumber`): your code decides with its result.

## Turn it off, or try it first

| To                        | Set                                                      |
| ------------------------- | -------------------------------------------------------- |
| Turn it off for a run     | `PROBARA_QUARANTINE=0`, or `quarantine: false`           |
| Only log what it would do | `PROBARA_QUARANTINE=dry-run`, or `quarantine: 'dry-run'` |

## Repeat new tests

A scenario Probara does not know yet can run several times, so a flaky one shows before it is merged. An
admin turns it on in the project's stability settings; the formatter then repeats each new scenario 10, 5, 3
or 2 times: the longer it takes, the fewer. One that takes over five minutes is not repeated.

Add the plugin to the configuration:

```js
// cucumber.js
export default {
  format: ['@probara/cucumber-reporter'],
  plugin: ['@probara/cucumber-reporter/plugin'],
  formatOptions: { probara: { projectId: 'SHOP' } },
};
```

Every attempt is a result in Probara, marked as a repeat. A new scenario passes when any attempt passed,
unless the project says that a flaky new scenario fails the job.

- Nothing is repeated when Probara cannot be reached, or when too many tests look new at once (over 30
  tests and over 30% of the run, by default): that is a renamed folder, not new tests.
- A scenario linked by a case id is new until one of its cases has a result. One linked to a case of another
  project is never new, and with `createMissingCases: false` only a linked scenario can be.
- To keep a scenario from repeating (it cannot run twice), tag it, its rule or its feature with
  `@probara_no_repeat`.
- Cucumber decides what runs before the first scenario, so the number of repeats comes from the time
  the steps of the scenario may take (five seconds each), not from its first attempt.

`PROBARA_REPEAT_NEW_TESTS=0` or `repeatNewTests: false` turns the repeats off for a run.

## Matrix jobs: set the variant

Probara compares the results of one commit to tell a flaky test from a broken one. The legs of a matrix
are not the same run twice: a test that fails on Windows and passes on Linux is not flaky. Name each leg
with `PROBARA_VARIANT` (or `variant`), so its tests have their own history and their own quarantine:

```yaml
jobs:
  test:
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, windows-latest]
        node: [22, 24]
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: ${{ matrix.node }}
      - run: npm ci
      - run: npx cucumber-js --format @probara/cucumber-reporter
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
          PROBARA_VARIANT: ${{ matrix.os }}-node${{ matrix.node }}
```

## See also

- [Configuration](configuration.md#options): every option and variable.
- [Reports from forks](ci/github-actions.md#fork-pull-requests).
