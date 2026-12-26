# Quarantine and new tests

A test quarantined in Probara still runs and is still reported as failed, but it no longer fails the
job. You quarantine a test by hand, in **Stability**. A project can also turn on automatic quarantine,
which covers flaky tests only and shows as `quarantined automatically`.

With the reporter there is nothing to set up: it reads the list and corrects the exit
code of `npx playwright test`.

## What it looks like

Here `pays by card` is quarantined, and nothing else fails:

<!-- project: quarantine, exit: 1 -->

```ts
// tests/cart.spec.ts
import { expect, test } from '@playwright/test';

test('adds an item', () => {
  expect(1 + 1).toBe(2);
});

test('pays by card', () => {
  expect('timeout').toBe('paid');
});
```

<!-- output: quarantine, scenario: quarantine -->

```text
$ npx playwright test
[probara] Sending 2 results of 2 tests (1 passed, 1 failed, 0 skipped, 0 blocked)
[probara] Recorded 2 results (1 new case, 0 unmatched) in R-1 (closed): https://app.probara.net/projects/SHOP/runs/R-1
[probara] Attached 1 file to results (0 skipped, 0 failed)
[probara] 1 failure is quarantined in Probara:
[probara]   - pays by card (SHOP-41): flaky, quarantined automatically, https://app.probara.net/projects/SHOP?case=SHOP-41
[probara] Exit code 0 instead of 1: only quarantined tests failed
```

The reporter gives Playwright the final status of the run, which every Playwright version it supports
takes. Playwright's own reports still show the test as failed.

## When the exit code becomes 0

All of these must hold:

- The project uses quarantine, and Probara answered with its quarantined tests.
- Every test that failed in the end is quarantined. A failed attempt that a retry fixed does not count.
- Nothing else failed ([below](#what-is-never-excused)).
- Probara recorded the results. A failure nobody can see in Probara is never hidden.

Otherwise the exit code stays the one of Playwright. When Probara cannot be reached or refuses the token, one
warning says so and the failures fail the job as usual.

## What is never excused

- An error outside a test (a file that failed to load, a global setup or teardown), a `beforeAll` or
  `afterAll` that failed, a run that timed out (`globalTimeout`) or was interrupted, and a run
  `maxFailures` (`-x`) cut short.
- A flaky test with `failOnFlakyTests`, even a quarantined one: Playwright fails the run although the test
  passed on a retry. The log names it.
- Probara Snap screenshots that `snapFailOnUploadFailure` requires and that were not sent.
- A failed test left out with `probara.ignore()`: nobody can see it in Probara.
- A shard with the `blob` reporter only: the job that runs `merge-reports` with the reporter
  decides.

## Turn it off, or try it first

| To                        | Set                                                      |
| ------------------------- | -------------------------------------------------------- |
| Turn it off for a run     | `PROBARA_QUARANTINE=0`, or `quarantine: false`           |
| Only log what it would do | `PROBARA_QUARANTINE=dry-run`, or `quarantine: 'dry-run'` |

## Repeat new tests

A test Probara does not know yet can run several times, so a flaky one shows before it is merged. An
admin turns it on in the project's stability settings; the reporter then repeats each new test 10, 5, 3
or 2 times: the longer it takes, the fewer. One that takes over five minutes is not repeated.

Playwright decides how many times each test runs before the first one starts, so the copies come from
its own `repeatEach`, and the reporter leaves out the ones no new test needs. It takes Playwright
1.62 or later, and you turn it on yourself:

<!-- project: repeats -->

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  // Ten repeats and the first attempt, for a new test. Every other test still runs once.
  repeatEach: process.env.CI ? 11 : 1,
  reporter: [['list'], ['@probara/playwright-reporter', { repeatNewTests: !!process.env.CI }]],
});
```

Then take `test` and `expect` from the reporter in your tests, or in the file with your fixtures:

```ts
// tests/cart.spec.ts
import { expect, test } from '@probara/playwright-reporter/repeats';

test('adds up the cart', () => {
  expect(19.9 + 5).toBeCloseTo(24.9);
});
```

With it, the first attempt of a new test decides how many of its copies run. The others end as skipped in
Playwright's own report, without their `beforeEach` hooks, their fixtures or their body; Probara does not
receive them, and they do not change the exit code. If you have a `test` of your own, join both with
[`mergeTests`](https://playwright.dev/docs/test-fixtures#combine-custom-fixtures-from-multiple-modules),
the one of the reporter first: `mergeTests(repeats, yours)`. In the other order your automatic fixtures
(`auto: true`) also run in the copies that are left out. The `test` of
`@probara/playwright-reporter/test-context` already has the repeats.

Tests that depend on each other go in a serial group (`test.describe.serial`): its copies run whole or not at
all, by the time of the whole group, and only when all its tests are new.

Every attempt is a result in Probara, marked as a repeat. A new test passes when any attempt passed,
unless the project says that a flaky new test fails the job.

- Nothing is repeated when Probara cannot be reached, or when too many tests look new at once (over 30
  tests and over 30% of the run, by default): that is a renamed folder, not new tests.
- A test linked by a case id is new until one of its cases has a result. One linked to a case of another
  project is never new, and with `createMissingCases: false` only a linked test can be.
- To keep one test from repeating (it cannot run twice), annotate it, or its `describe`, with
  `probara_no_repeat`: `test('pays', { annotation: { type: 'probara_no_repeat' } }, …)`. With the `test` of
  `@probara/playwright-reporter/repeats` you can call `probara.noRepeat()` in it instead; without it the
  call comes too late, and a warning says so. With `maxFailures` (`-x`) use the annotation: the copies are
  chosen before the run.
- Only a case id in a title or in a `probara_case` annotation counts here: `probara.id()` runs with the
  test, after Playwright knows how many times to run it.
- A test with the `test` of `@playwright/test` is repeated by its timeout instead, the longest it can
  take: two more times with the default 30 seconds, none without a timeout. So is a copy that `--shard`
  puts in another shard than its first attempt, and every new test of a run with `maxFailures` (`-x`):
  an `afterEach` hook may fail in a copy that is left out, and Playwright would count it. A serial group
  goes by the sum of its timeouts.
- A copy that starts before the first attempt ends waits for it, and keeps its worker meanwhile. Each copy
  has a worker process of its own, so `beforeAll` and `afterAll` run even for one that is left out.
- Without `repeatEach`, or before Playwright 1.62, one warning says that nothing is repeated.
- Do not set `repeatEach: 11` without `repeatNewTests`, or with `repeatNewTests: false`: every test would
  run 11 times.

`PROBARA_REPEAT_NEW_TESTS=0` turns the repeats off for a run: with `repeatNewTests: true` in the config, no
copy of `repeatEach` runs.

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
      - run: npx playwright test
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
          PROBARA_VARIANT: ${{ matrix.os }}-node${{ matrix.node }}
```

## See also

- [Configuration](configuration.md#options): every option and variable.
- [Reports from forks](ci/github-actions.md#fork-pull-requests).
