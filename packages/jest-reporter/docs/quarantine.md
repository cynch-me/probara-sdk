# Quarantine and new tests

A test quarantined in Probara still runs and is still reported as failed, but it no longer fails the
job. You quarantine a test by hand, in **Stability**. A project can also turn on automatic quarantine,
which covers flaky tests only and shows as `quarantined automatically`.

With the reporter there is nothing to set up: it reads the list and corrects the exit
code of `npx jest`.

## What it looks like

Here `pays by card` is quarantined, and nothing else fails:

<!-- project: quarantine, exit: 1 -->

```js
// tests/cart.test.js
test('adds an item', () => {
  expect(1 + 1).toBe(2);
});

test('pays by card', () => {
  expect('timeout').toBe('paid');
});
```

<!-- output: quarantine, scenario: quarantine -->

```text
$ npx jest
[probara] Sending 2 results of 2 tests (1 passed, 1 failed, 0 skipped, 0 blocked)
[probara] Recorded 2 results (1 new case, 0 unmatched) in R-1 (closed): https://app.probara.net/projects/SHOP/runs/R-1
[probara] 1 failure is quarantined in Probara:
[probara]   - pays by card (SHOP-41): flaky, quarantined automatically, https://app.probara.net/projects/SHOP?case=SHOP-41
[probara] Exit code 0 instead of 1: only quarantined tests failed
```

The reporter does it once Jest is done: Jest's own output still shows the test as failed.

## When the exit code becomes 0

All of these must hold:

- The project uses quarantine, and Probara answered with its quarantined tests.
- Every test that failed in the end is quarantined. A failed attempt that a retry fixed does not count.
- Nothing else failed ([below](#what-is-never-excused)).
- Probara recorded the results. A failure nobody can see in Probara is never hidden.

Otherwise the exit code stays the one of Jest. When Probara cannot be reached or refuses the token, one
warning says so and the failures fail the job as usual.

## What is never excused

- A test file that failed to load, an obsolete snapshot under `--ci`, a run
  that was interrupted, and a run `--bail` cut short.
- A failed test left out by `probara.ignore()`: nobody can see it in Probara.
- A coverage threshold (`coverageThreshold`) that was missed, a `globalTeardown` that failed and a
  reporter that failed: Jest decides those after the reporter, and still exits 1.
- A run in watch mode: quarantine and repeats are for CI.

## Turn it off, or try it first

| To                        | Set                                                      |
| ------------------------- | -------------------------------------------------------- |
| Turn it off for a run     | `PROBARA_QUARANTINE=0`, or `quarantine: false`           |
| Only log what it would do | `PROBARA_QUARANTINE=dry-run`, or `quarantine: 'dry-run'` |

## Repeat new tests

A test Probara does not know yet can run several times, so a flaky one shows before it is merged. An
admin turns it on in the project's stability settings; the reporter then repeats each new test 10, 5, 3
or 2 times: the longer it takes, the fewer. One that takes over five minutes is not repeated.

Add the reporter's setup file:

<!-- project: repeats -->

```js
reporters: ['default', '@probara/jest-reporter'],
setupFilesAfterEnv: ['@probara/jest-reporter/setup'],
```

Every attempt is a result in Probara, marked as a repeat. A new test passes when any attempt passed,
unless the project says that a flaky new test fails the job.

- Nothing is repeated when Probara cannot be reached, or when too many tests look new at once (over 30
  tests and over 30% of the run, by default): that is a renamed folder, not new tests.
- A test linked by a case id is new until one of its cases has a result. One linked to a case of another
  project is never new, and with `createMissingCases: false` only a linked test can be.
- To keep one test from repeating (it cannot run twice), call `probara.noRepeat()` in it.
- Without the setup file nothing is repeated, and one warning says so.
- These run once: a test with a snapshot, `test.concurrent`, a test in a `describe` that is retried as a
  whole, and a test whose title uses `{displayName}`.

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
      - run: npx jest
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
          PROBARA_VARIANT: ${{ matrix.os }}-node${{ matrix.node }}
```

## See also

- [Configuration](configuration.md#options): every option and variable.
- [Reports from forks](ci/github-actions.md#fork-pull-requests).
