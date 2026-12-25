# Quarantine

A test quarantined in Probara still runs and is still reported as failed, but it no longer fails the
job. Probara quarantines the flaky tests of a project by its rules. A broken test is only
quarantined by hand, in **Stability**.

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

## New tests are not repeated

The project setting that repeats new tests does nothing in Cypress: it gives a plugin no way to run a
test again. Use [`cypress run`'s own retries](retries.md), whose attempts are all reported.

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
