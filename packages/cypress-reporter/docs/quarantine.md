# Quarantine and new tests

A test quarantined in Probara still runs and is still reported as failed, but it no longer fails the
job. You quarantine a test by hand, in **Stability**. A project can also turn on automatic quarantine,
which covers flaky tests only and shows as `quarantined automatically`.

Cypress takes its exit code from the number of failed tests and lets no plugin or reporter change it. So
run it through the [Probara CLI](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/README.md),
which reads the decision of the reporter:

```bash
npm i -D @probara/cli
npx probara run -- cypress run
```

With one quarantined failure and nothing else failing, the command exits 0 instead of 1:

```text
[probara] 1 failure is quarantined in Probara:
[probara]   - Checkout > pays by card (SHOP-41): flaky, quarantined automatically, https://app.probara.net/projects/SHOP?case=SHOP-41
[probara] Exit code 0 instead of 1: only quarantined tests failed
```

The reporter needs its [`setupNodeEvents` plugin](../README.md#quick-start), which knows when the whole
run ended. Without `probara run`, everything is reported as usual and Cypress keeps its exit code.

## When the exit code becomes 0

All of these must hold:

- The project uses quarantine, and Probara answered with its quarantined tests.
- Every test that failed in the end is quarantined. A failed attempt that a retry fixed does not count.
- Nothing else failed: a hook, a spec that failed to load or crashed, a run that was interrupted.
- Probara recorded the results. A failure nobody can see in Probara is never hidden.

Otherwise the exit code stays the one of Cypress. When Probara cannot be reached or refuses the token,
one warning says so and the failures fail the job as usual.

| To                        | Set                                                      |
| ------------------------- | -------------------------------------------------------- |
| Turn it off for a run     | `PROBARA_QUARANTINE=0`, or `quarantine: false`           |
| Only log what it would do | `PROBARA_QUARANTINE=dry-run`, or `quarantine: 'dry-run'` |

## Repeat new tests

A test Probara does not know yet can run several times, so a flaky one shows before it is merged. An
admin turns it on in the project's stability settings; the reporter then repeats each new test 10, 5, 3
or 2 times: the longer it takes, the fewer. One that takes over five minutes is not repeated.

It needs the plugin and the reporter's support file:

```js
// cypress/support/e2e.js
require('@probara/cypress-reporter/support');
```

Cypress shows the repeats as attempts of the test, each with its hooks, and every attempt is a result in
Probara, marked as a repeat. A new test passes when any attempt passed, unless the project says that a
flaky new test fails the job. Cypress counts it the same way, so its exit code follows with or without
`probara run`.

- Nothing is repeated when Probara cannot be reached, or when too many tests look new at once (over 30
  tests and over 30% of the specs run so far, by default): that is a renamed folder, not new tests.
- A test linked by a case id is new until one of its cases has a result. One linked to a case of another
  project is never new, and with `createMissingCases: false` only a linked test can be.
- To keep one test from repeating (it cannot run twice), call `probara.noRepeat()` in it.
- A `beforeEach` or `afterEach` that fails counts against its attempt only, when another one passed. A
  `before` or `after` that fails always fails the job.
- Without the support file nothing is repeated, and one warning says so.
- These run as Cypress runs them, with its own `retries`: a test with `testIsolation: false`, and two tests of one spec with the same name. `cypress open` repeats nothing.

`PROBARA_REPEAT_NEW_TESTS=0` or `repeatNewTests: false` turns the repeats off for a run.

## Matrix jobs: set the variant

Probara compares the results of one commit to tell a flaky test from a broken one. The legs of a matrix
are not the same run twice: a test that fails in Firefox and passes in Chrome is not flaky. Name each leg
with `PROBARA_VARIANT` (or `variant`), so its tests have their own history and their own quarantine:

```yaml
jobs:
  e2e:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        browser: [chrome, firefox]
    steps:
      - uses: actions/checkout@v5
      - run: npm ci
      - run: npx probara run -- cypress run --browser ${{ matrix.browser }}
        env:
          PROBARA_API_TOKEN: ${{ secrets.PROBARA_API_TOKEN }}
          PROBARA_PROJECT: SHOP
          PROBARA_VARIANT: ${{ matrix.browser }}
```

## See also

- [Configuration](configuration.md): every option and variable.
- [Reports from forks](ci/github-actions.md#fork-pull-requests).
