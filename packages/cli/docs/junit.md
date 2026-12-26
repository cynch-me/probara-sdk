# JUnit mapping and dialects

Every `<testcase>` of every file becomes one Probara result (or one per linked case). This page
shows how each part of a report is read, then how each framework should write its report.

## Quick path

1. Make the framework write JUnit XML: pick your tool below ([Jest](#jest), [pytest](#pytest),
   [Playwright](#playwright), [Maven Surefire](#maven-surefire), [Go with gotestsum](#go-with-gotestsum),
   [Cypress](#cypress), [Vitest](#vitest), [any other tool](#generic-junit)).
2. Run `probara import junit <files> --dry-run` and read the keys it prints: they are what cases
   are matched on.
3. Import the files. The dialect is detected per file; `--dialect` overrides it for every file.

## From JUnit elements to results

| JUnit                                          | Probara                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| `<testsuites>` or a single root `<testsuite>`  | One import. Every file of the command goes into the same run.                      |
| `<testsuite>`, nested ones included            | A group of testcases. Its `timestamp` is when they ran.                            |
| `<testcase>`                                   | One result, or one per case it links to ([linking](linking.md)).                   |
| `classname`, `name` (and `file`)               | The title path, file and automation key, per [dialect](#dialects)                  |
| `time` (seconds)                               | The duration, in milliseconds (rounded)                                            |
| `<failure>`, `<error>`, `<skipped>`, none      | The status (see below)                                                             |
| `message` and text of the outcome element      | The notes: the message, then the stack or output                                   |
| `<system-out>`, `<system-err>` of the testcase | Its end is the output of a failed result ([output](#output))                       |
| `<property name="probara_case">`               | Case ids ([linking](linking.md#the-probara_case-property))                         |
| `<property name="probara_status">`             | The slug of the status the test sets for itself ([below](#the-status-a-test-sets)) |
| `<property name="probara_attachment">`         | A file to attach ([attachments](attachments.md))                                   |

Other properties, suite-level output and the counts on `<testsuite>` are not read. A testcase
without a `name`, or whose name holds no title (a Playwright name of only `›`), is skipped with a
warning that names the file.

### Statuses

| The testcase has                                    | Results                                        |
| --------------------------------------------------- | ---------------------------------------------- |
| `<flakyFailure>` or `<flakyError>` only (it passed) | one `failed` per element, then one `passed`    |
| `<failure>` or `<error>` plus `<rerunFailure>`...   | one `failed` for the error and one per element |

gotestsum with `--rerun-fails` writes the testcase again for each run: those are attempts too.

Without those options, most tools write only the final attempt: a flaky test is a plain pass.

### The status a test sets

A `<property name="probara_status" value="known_issue"/>` on the testcase sends its result with that
status of your organization, by its slug, whatever the test did and whatever `--status-mapping` says.
With pytest that is `record_property("probara_status", "known_issue")`; with Playwright, an annotation
`{ type: 'probara_status', description: 'known_issue' }`. The earlier attempts of a test that ended
passing keep theirs. A value that cannot be a slug is ignored with a warning.

### Durations and timestamps

- **Duration**: the testcase `time`, in seconds, times 1000 and rounded. A testcase without a
  numeric `time` (Playwright's skipped tests) has no duration.
- **When it ran**: the `timestamp` of the testcase (GoogleTest), else of its `<testsuite>`, else of the
  root. A test without any (Surefire) sends none. `probara validate junit` warns about a time in the
  future and about one over an hour, 24 hours or 30 days old.
- **Time zones**: a timestamp with `Z` or an offset (`2026-09-29T14:05:00-05:00`) is exact. One
  without an offset is read as the local time of the machine that runs the import, except for
  Jest: jest-junit writes UTC without an offset, so the CLI adds the `Z`. If the tests ran in
  another time zone than the import, set `TZ` for the import (`TZ=UTC probara import junit ...`).

### Output

A failed or blocked result carries what the test printed: the last 16,000 characters of its
`<system-out>`, then its `<system-err>`. An attempt that has its own (a Surefire rerun) carries that one.
They are not copied into the notes. The CLI also reads them for `[[ATTACHMENT|path]]` lines, and
`--attach-output` attaches them as `system-out.txt` and
`system-err.txt` ([attachments](attachments.md#test-output)).

### Suites of created cases

A created case goes into a suite path built from the report: the classname for pytest (split on
`.`), Surefire (split on `$`) and generic reports; the file, then the describe blocks, for Jest,
Playwright and Vitest; the spec for Cypress; the package, then the parent tests, for Go.

### Order and several files

- Files follow the order of the paths on the command line; the files of one glob or directory are
  sorted by path. Results keep the order of the testcases in each file.
- Every file goes into one run. When the same test appears twice (two files, or a rerun written as
  two testcases), both results are recorded, and the run case keeps the **last** one.
- A file matched by two patterns is read once.

## Dialects

### Dialect detection

The dialect is detected per file, in this order. The first match wins:

| Dialect         | Detected by                                                                                                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gotestsum`     | a suite property `go.version`                                                                                                                                                                             |
| `pytest`        | the root named `pytest tests`, or a suite named `pytest`                                                                                                                                                  |
| `jest`          | the root named `jest tests`                                                                                                                                                                               |
| `vitest`        | the root named `vitest tests`, which Vitest's built-in junit reporter writes                                                                                                                              |
| `surefire`      | a root `<testsuite>` with a Surefire schema attribute or `surefire.*` properties                                                                                                                          |
| `playwright`    | every classname equals its suite name, and the root has an `id` or a name holds `›`                                                                                                                       |
| `cypress-junit` | the root named `Mocha Tests`, one testsuite naming a `cypress/` or `*.cy.*` file, and every classname the name ends with (or equals); Cypress's built-in `junit` reporter and cypress-junit both write it |
| `generic`       | anything else                                                                                                                                                                                             |

The pre-flight log names the dialect of each file (`reports/go.xml: gotestsum, 13 results`). Pass
`--dialect <name>` when a tool mimics another one, or a custom `JEST_JUNIT_SUITE_NAME` or root name
hides the marks. `--dialect` applies to every file of the command, so import files of different
tools with one command each when you need it. Changing the dialect of a report changes its keys.

A report is read as `cypress-junit` only when **all** of these hold, so no other tool's file loses
its own reading (a wrong dialect changes every key):

| Mark                                                            | Why                                                                                                                                                                                                                                    |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a `<testsuites>` root, named `Mocha Tests`                      | the title both Cypress JUnit reporters give the root of a spec; a Surefire report has no wrapper, and no other supported tool writes this root name. A project that renames it (`testsuitesTitle`) must pass `--dialect cypress-junit` |
| every testcase's classname is the end of its name, or equals it | the classname is the test title and the name its full title: the shape of the Cypress JUnit reporters, not of a writer that fills a classname of its own                                                                               |
| exactly one testsuite has a `file`                              | a Cypress JUnit reporter writes one file per report: the root suite of the spec. Two would be another writer, or several specs in one document                                                                                         |
| that file is a Cypress spec                                     | a `cypress/` path segment, or a `.cy.js`, `.cy.jsx`, `.cy.ts` or `.cy.tsx` name: this is what keeps a mocha-junit report of another tool out                                                                                           |

### Jest

Use [jest-junit](https://github.com/jest-community/jest-junit) with the file attribute on:

```bash
JEST_JUNIT_OUTPUT_DIR=reports JEST_JUNIT_ADD_FILE_ATTRIBUTE=true npx jest --ci --reporters=default --reporters=jest-junit
npx @probara/cli import junit reports/junit.xml
```

`JEST_JUNIT_ADD_FILE_ATTRIBUTE=true` adds the test file to each testcase, and so to its key: two
files with the same describe and test names then stay two cases. Without it, the key is the name
alone. Decide once: turning it on later changes every key.

- **Identity**: the `file` attribute when present; the title path is the test name, which
  jest-junit writes as the describe blocks and the title joined with spaces (the classname repeats
  it and is ignored). A test outside any describe has no suite name.
- **Timestamps**: UTC without an offset; the CLI adds `Z`.
- **Quirks**: jest-junit writes every failure as `<failure>` (never `<error>`), `<skipped/>` has no
  reason, and testcases get no output: `JEST_JUNIT_INCLUDE_CONSOLE_OUTPUT` writes a suite-level
  output, which the CLI does not read.

Real keys, from jest 30 and jest-junit 17 with the file attribute:

<!-- output: dry-run-stdout -->

```text
$ PROBARA_PROJECT=PRB probara import junit reports/junit.xml --dry-run
passed	PRB-12	src/__tests__/login.test.js > login logs in with a valid password
failed	-	src/__tests__/login.test.js > login rejects a wrong password
failed	-	src/__tests__/login.test.js > login crashes on an unexpected exception
skipped	-	src/__tests__/login.test.js > login supports SSO (skipped: SSO provider not configured)
passed	-	src/__tests__/login.test.js > login session refresh renews the token before expiry
passed	-	src/__tests__/login.test.js > login username alice has length 5
passed	-	src/__tests__/login.test.js > login username bob has length 3
passed	-	src/__tests__/login.test.js > login prints to stdout and stderr
passed	-	src/__tests__/login.test.js > login accepts café and ñandú
passed	PRB-13	src/__tests__/top-level.test.js > top-level test outside any describe
Total: 10 results from 1 file (7 passed, 2 failed, 1 skipped, 0 blocked)
```

### pytest

```bash
pytest --junitxml=reports/pytest.xml
npx @probara/cli import junit reports/pytest.xml
```

The default `junit_family=xunit2` is fine; `xunit1` gives the same keys (its `file` attribute is
ignored). Add `-o junit_logging=all` if you want the captured output as attachments
(`--attach-output`).

- **Identity**: the classname (the module path, then the classes: `tests.test_login.TestSession`)
  and the test name, parameters included (`test_username_length[alice-5]`).
- **Linking**: `record_property("probara_case", "SHOP-12")`, or an id in the function name, in
  upper case: `test_SHOP_12_...`. `test_shop_12_...` is not an id: codes are case-sensitive.
- **Statuses**: an assertion or exception in the test is `<failure>`; an exception in a fixture
  (setup or teardown) is `<error>`, which `--error-status blocked` records as blocked.
- **Timestamps**: local time with an offset: exact.
- **Quirks**: pytest escapes non-ASCII parameter ids in names (`caf\xe9`), so the key holds the
  escape. Suites are the dotted module path.

Real keys, from pytest 8.4:

<!-- output: dry-run-stdout -->

```text
$ PROBARA_PROJECT=PRB probara import junit reports/pytest.xml --dry-run
passed	-	tests.test_login > test_prb_12_logs_in_with_a_valid_password
failed	-	tests.test_login > test_rejects_a_wrong_password
failed	-	tests.test_login > test_crashes_on_an_unexpected_exception
failed	-	tests.test_login > test_errors_in_fixture_setup
skipped	-	tests.test_login > test_supports_sso
passed	-	tests.test_login.TestSession.TestRefresh > test_renews_the_token_before_expiry
passed	-	tests.test_login > test_username_length[alice-5]
passed	-	tests.test_login > test_username_length[bob-3]
passed	PRB-13	tests.test_login > test_records_a_probara_case_property
passed	-	tests.test_login > test_prints_to_stdout_and_stderr
passed	-	tests.test_login > test_accepts_café_and_ñandú
passed	PRB-14	tests.test_login > test_unicode_parameter_ids[accepts caf\xe9]
passed	-	tests.test_login > test_unicode_parameter_ids[rejects \xf1and\xfa]
Total: 13 results from 1 file (9 passed, 3 failed, 1 skipped, 0 blocked)
```

The first test is not linked: `prb_12` is lower case.

### Playwright

Add the `junit` reporter next to the one you use:

```js
// playwright.config.js
module.exports = defineConfig({
  reporter: [['list'], ['junit', { outputFile: 'reports/playwright.xml' }]],
});
```

```bash
npx playwright test
npx @probara/cli import junit reports/playwright.xml
```

- **Identity**: the file is the spec path (relative to `testDir`), and the title path is the describe
  blocks and the title (Playwright joins them with `›`): `login.spec.js > login > logs in`. The
  Playwright project is a context value of the result and not part of the key, so the projects that run
  the same test share one case, with one result per project run. The project is shown on the result, but
  it never creates a parameter of a new case. The `[project] ` prefix of
  `includeProjectInTestName` is removed.
- **Linking**: an annotation `{ type: 'probara_case', description: 'SHOP-12' }` becomes a testcase
  property; ids in titles work too. Tags (`@smoke`) are not written by Playwright.
- **Statuses**: an `expect` failure is `<failure>`, a thrown error is `<error>`. The skip reason
  comes from the `skip` property Playwright writes.
- **Retries**: by default a flaky test is a plain pass, and its time is the sum of every attempt.
  `includeRetries` (the `PLAYWRIGHT_JUNIT_INCLUDE_RETRIES=1` variable) keeps each attempt, and each
  is a result.
- **Attachments**: Playwright writes `[[ATTACHMENT|...]]` lines for attachments with a `path`
  only. Attachments with a `body` (`testInfo.attach('note', { body })`) never reach the XML, so
  the CLI cannot upload them: write them to a file and attach the path instead.
- **Timestamps**: UTC with `Z`.

Real keys, from Playwright 1.63 with one project named `node`:

<!-- output: dry-run-stdout -->

```text
$ PROBARA_PROJECT=PRB probara import junit reports/playwright.xml --dry-run
passed	PRB-12	login.spec.js > login > logs in with a valid password
failed	-	login.spec.js > login > rejects a wrong password
failed	-	login.spec.js > login > crashes on an unexpected exception
skipped	-	login.spec.js > login > supports SSO
passed	-	login.spec.js > login > session > refresh > renews the token before expiry
passed	-	login.spec.js > login > username alice has length 5
passed	-	login.spec.js > login > username bob has length 3
passed	PRB-13	login.spec.js > login > records a probara case annotation
passed	-	login.spec.js > login > attaches a file and a body
passed	-	login.spec.js > login > prints to stdout and stderr
passed	-	login.spec.js > login > accepts café and ñandú
passed	-	login.spec.js > login > is flaky and passes on retry
passed	PRB-14	login.spec.js > top-level test outside any describe
Total: 13 results from 1 file (10 passed, 2 failed, 1 skipped, 0 blocked)
```

### Maven Surefire

Surefire writes one `TEST-<class>.xml` per test class into `target/surefire-reports`. Import the
folder:

```bash
mvn test
npx @probara/cli import junit target/surefire-reports
```

By default Surefire names testcases after the **methods** and ignores `@DisplayName`, so a
parameterized test becomes `usernameLength(String, int)[1]`: the key holds the index, which shifts
when you insert a case. For readable, stable names, turn on the phrased reporter (Surefire 3,
JUnit 5):

```xml
<plugin>
  <groupId>org.apache.maven.plugins</groupId>
  <artifactId>maven-surefire-plugin</artifactId>
  <configuration>
    <statelessTestsetReporter implementation="org.apache.maven.plugin.surefire.extensions.junit5.JUnit5Xml30StatelessReporter">
      <usePhrasedTestCaseMethodName>true</usePhrasedTestCaseMethodName>
    </statelessTestsetReporter>
  </configuration>
</plugin>
```

- **Identity**: the classname (the fully qualified class; nested classes after `$`) and the name.
  Turning the phrased names on changes every key.
- **Linking**: `@DisplayName("SHOP-12 logs in")` with the phrased reporter, or `SHOP_12` in the
  method name. `TestReporter.publishEntry` does not reach the XML.
- **Statuses**: an `AssertionFailedError` is `<failure>`, any other exception `<error>`.
- **Reruns**: with `-Dsurefire.rerunFailingTestsCount=2`, a test that passes on a retry has a
  failed result per failed run, then a passed one. With reruns on, Surefire drops the
  output of passing tests.
- **Timestamps**: Surefire writes none, so no execution time is sent.

Real keys, from Surefire 3.6 and JUnit 5.14 with the phrased reporter:

<!-- output: dry-run-stdout -->

```text
$ PROBARA_PROJECT=PRB probara import junit target/surefire-reports --dry-run
failed	-	me.probara.fixture.FlakyTest > passesOnTheSecondAttempt
skipped	-	me.probara.fixture.LoginTest > supportsSso
passed	-	me.probara.fixture.LoginTest > accepts café and ñandú
failed	-	me.probara.fixture.LoginTest > crashesOnAnUnexpectedException
failed	-	me.probara.fixture.LoginTest > rejectsAWrongPassword
passed	PRB-12	me.probara.fixture.LoginTest > logs in with a valid password
passed	-	me.probara.fixture.LoginTest > printsToStdoutAndStderr
passed	-	me.probara.fixture.LoginTest > recordsAProbaraCaseEntry(TestReporter)
passed	-	me.probara.fixture.LoginTest > usernameLength(String, int) username alice has length 5
passed	-	me.probara.fixture.LoginTest > usernameLength(String, int) username bob has length 3
passed	-	me.probara.fixture.LoginTest$Session$Refresh > renewsTheTokenBeforeExpiry
Total: 11 results from 2 files (7 passed, 3 failed, 1 skipped, 0 blocked)
```

Methods without a `@DisplayName` keep their name. The two files come in path order.

### Go with gotestsum

`go test` has no JUnit output; [gotestsum](https://github.com/gotestyourself/gotestsum) writes it:

```bash
gotestsum --junitfile reports/go.xml -- ./...
npx @probara/cli import junit reports/go.xml
```

Keep the default `--junitfile-testcase-classname` (the full import path): the `short` form keys
two packages of the same name as one.

- **Identity**: the package, then the test name split on `/`:
  `example.com/shop/cart > TestCart > adds_an_item`. Go writes spaces in subtest names as `_`.
- **Parent tests**: gotestsum writes a parent test as a testcase of its own, next to its subtests.
  The CLI drops a parent that has subtests, unless it failed by itself: none of its subtests failed,
  or its own output has an error line (`cart_test.go:12: ...`) or a panic. A line of `t.Log` looks
  the same, so a parent that logs is kept too when a subtest fails. A `t.Fail()` without a message
  next to a failed subtest leaves no line, and is not seen: use `t.Error`.
- **Statuses**: every failure is `<failure>`; the notes hold the test's output (`=== RUN`, the
  `file.go:17:` lines and `--- FAIL`). The skip reason is taken from the `t.Skip` line.
- **Panics**: a panic ends the test binary, so the tests of that package that had not run yet are
  not in the report at all, and cannot be imported.
- **Quirks**: failures come first in the file, then skips, then passes. The output of passing tests
  is never written.
- **Timestamps**: local time with an offset: exact.

Real keys, from gotestsum 1.13 and Go 1.27:

<!-- output: dry-run-stdout -->

```text
$ PROBARA_PROJECT=PRB probara import junit reports/go.xml --dry-run
failed	-	example.com/probarafixture/auth > TestRejectsAWrongPassword
failed	-	example.com/probarafixture/auth > TestLogin > failing_subtest
skipped	-	example.com/probarafixture/auth > TestSupportsSSO
skipped	-	example.com/probarafixture/auth > TestLogin > skipped_subtest
passed	-	example.com/probarafixture/auth > TestPRB12LogsInWithAValidPassword
passed	PRB-12	example.com/probarafixture/auth > TestLogin > logs_in_with_a_valid_password
passed	-	example.com/probarafixture/auth > TestLogin > session > refresh_renews_the_token_before_expiry
passed	-	example.com/probarafixture/auth > TestLogin > accepts_café_and_ñandú
passed	-	example.com/probarafixture/auth > TestUsernameLength > alice
passed	-	example.com/probarafixture/auth > TestUsernameLength > bob
passed	-	example.com/probarafixture/auth > TestPrintsToStdoutAndStderr
failed	-	example.com/probarafixture/billing > TestCrashesOnAnUnexpectedPanic
passed	-	example.com/probarafixture/billing > TestChargesTheCard
Total: 13 results from 1 file (8 passed, 3 failed, 2 skipped, 0 blocked)
```

`TestLogin` itself is not there: it only failed because `failing_subtest` did. `TestPRB12...` is
not linked: `PRB12` has no `-` or `_`.

### Cypress

Cypress's built-in `junit` reporter (the mocha-junit-reporter Cypress bundles, built once per
spec) writes the XML, with nothing to install:

```js
// cypress.config.js
const { defineConfig } = require('cypress');

module.exports = defineConfig({
  reporter: 'junit',
  reporterOptions: { mochaFile: 'reports/cypress-[hash].xml', includePending: true },
});
```

```bash
npx cypress run
npx @probara/cli import junit reports/cypress-1a2b3c4d5e6f7a8b.xml
```

Import every file it wrote, with a glob:

```bash
npx @probara/cli import junit 'reports/cypress-*.xml' --dry-run
```

The [cypress-junit](https://www.npmjs.com/package/cypress-junit) package writes the same report
(`reporter: 'cypress-junit'`, same options), and both are read as the `cypress-junit` dialect, with
the same keys.

- **`[hash]` in `mochaFile`**: the reporter is built per spec and **deletes and rewrites the file
  for every one of them**, so one name keeps only the last spec. Put `[hash]` in it (the reporter
  replaces it with a digest of the XML it writes) and import all the files, as above.
- **`includePending`**: without it, `it.skip` and a pending test are left out of the report
  entirely, not reported as skipped. Turn it on to import them.
- **Identity**: the file is the spec path (the `file` attribute of the `Root Suite`, which
  the reporter writes for the spec and no describe suite has), and the title is the whole
  `fullTitle()`: `cypress/e2e/login.cy.js > login session refresh renews the token`. The describes
  are joined with a space, so they cannot be split back out: the title is **one segment**, which is
  what [`@probara/cypress-reporter`](https://github.com/cynch-me/probara-sdk) reports with too, so
  both paths link the same cases. A test outside any describe gets the title alone.
- **Suites**: the spec path. The describes of a test are lost in the report, so a created case goes
  under the spec, not under its describes.
- **Linking**: ids in a title work (`it('accepts café (PRB-12)')`), as everywhere. There is no
  `probara_case` property: the reporter writes none.
- **Statuses**: an assertion and a thrown error are both `<failure>`, with the message and the stack
  (which names the spec through a `webpack://` path, and the Cypress runner for a thrown error).
  `it.skip` gives `<skipped/>` with no message.
- **Timestamps**: UTC without an offset, like Jest's: the CLI adds the `Z`.
- **Quirks**: `time` is in seconds, as everywhere, but a test that takes no measurable time is
  `0.000` (`0` from cypress-junit), a skipped one included (Playwright leaves `time` out of a skip;
  this one keeps it). No
  console output, no properties and no attachments ever reach the XML: `--attach-output` finds
  nothing in a Cypress JUnit report. The `antMode` and `jenkinsMode` options write another shape
  (the root suite is not written, and the classname and the name are flipped): do not use them.

Real keys, from cypress 16.1 and its built-in `junit` reporter (cypress-junit 0.0.2 gives the same):

<!-- output: dry-run-stdout -->

```text
$ PROBARA_PROJECT=PRB probara import junit reports/cypress-1a2b3c4d5e6f7a8b.xml --dry-run
passed	-	cypress/e2e/flaky.cy.js > top level in spec
passed	-	cypress/e2e/flaky.cy.js > Flaky passes first time
failed	-	cypress/e2e/flaky.cy.js > Flaky rejects a wrong password
failed	-	cypress/e2e/flaky.cy.js > Flaky crashes on an unexpected exception
skipped	-	cypress/e2e/flaky.cy.js > Flaky supports SSO (skipped: SSO provider not configured)
passed	PRB-12	cypress/e2e/flaky.cy.js > Flaky accepts café
passed	-	cypress/e2e/flaky.cy.js > Flaky accepts café and ñandú
passed	-	cypress/e2e/flaky.cy.js > Flaky session refresh renews the token before expiry
Total: 8 results from 1 file (5 passed, 2 failed, 1 skipped, 0 blocked)
```

A spec whose tests live outside any describe gets its own file, with the tests in the root suite
next to the `file` attribute: `cypress/e2e/root-only.cy.js > runs in the root suite`.

### Vitest

Vitest's built-in junit reporter writes the report, with no plugin:

```bash
npx vitest run --reporter=junit --outputFile=reports/vitest.xml
npx @probara/cli import junit reports/vitest.xml
```

The dialect is detected from the report, with no option. Tested with Vitest 3.2, 4.1 and 5.0.

Real keys, from Vitest 4.1.11 (3.2.7 and 5.0.3 give the same keys):

<!-- output: dry-run-stdout -->

```text
$ PROBARA_PROJECT=PRB probara import junit reports/vitest.xml --dry-run
passed	-	tests/background.test.ts > starts a timer that throws later
failed	-	tests/broken-import.test.ts > tests/broken-import.test.ts
passed	PRB-13	tests/cart.test.ts > cart > adds an item
skipped	-	tests/cart.test.ts > cart > removes an item
passed	PRB-12	tests/checkout.test.ts > checkout > accepts café and ñandú
failed	-	tests/checkout.test.ts > checkout > rejects a wrong coupon
failed	-	tests/checkout.test.ts > checkout > crashes on an unexpected exception
skipped	-	tests/checkout.test.ts > checkout > supports SSO
passed	-	tests/checkout.test.ts > checkout > session > renews the token before expiry
skipped	-	tests/checkout.test.ts > checkout > session > expired > signs the user out
passed	-	tests/checkout.test.ts > checkout > username alice has length 5
passed	-	tests/checkout.test.ts > checkout > username bob has length 3
passed	-	tests/checkout.test.ts > checkout > still rejects a known bad coupon
failed	-	tests/checkout.test.ts > checkout > expected to fail, but passes
failed	-	tests/checkout.test.ts > checkout > collects every soft failure
passed	-	tests/checkout.test.ts > checkout > passes on its third attempt
failed	-	tests/checkout.test.ts > checkout > fails on every attempt
skipped	-	tests/orders.test.ts > orders > lists the orders
failed	-	tests/orders.test.ts > orders
Total: 19 results from 1 file (8 passed, 7 failed, 4 skipped, 0 blocked)
```

- **Identity**: the file is the testcase's `file` attribute, or else the suite's name, the test
  file's path relative to the project root. The title path is the test's name split on `>` (with
  a space on each side), the separator Vitest puts between each describe and the test. The
  classname repeats the file and is not read. A test `PRB-12 accepts café and ñandú` in
  `describe('checkout')`, in `tests/checkout.test.ts`, has the key
  `tests/checkout.test.ts > checkout > accepts café and ñandú`.
- **`addFileAttribute`**: `addFileAttribute: true` in the reporter's options adds the `file`
  attribute to each testcase. The keys do not change, so the option is optional here.
- **Failures**: a failed assertion, a thrown error, a `test.fails` that passes and a failed
  `expect.soft` are `failed`. The message is the test's first failure, so an `expect.soft` shows
  only its first failed assertion. A `test.fails` that passes has the message `Expect test to fail`.
- **Skips**: `skip`, `todo` and the tests that `.only` leaves out are `skipped`. Vitest writes no
  reason.
- **Setup errors**: a file that fails to import, and a `beforeAll` or `afterAll` that throws, become
  one failed testcase named after the file or the suite.
- **Retries**: a test that passes on a retry is a plain pass, since Vitest writes no failure for its
  failed attempts. A test that fails on every attempt has one `<failure>` per attempt, and the import
  keeps the first.
- **Unhandled errors**: Vitest 5 writes an error that no test owns, such as a timer that throws after
  its test ended, to a suite named `vitest unhandled errors`. Those are not tests: the import leaves
  them out and prints one warning for the file. With `--fail-on-failed-tests`, the import exits 3
  when it left any out, as it does for a failed test.
- **Output**: a test's console output is in its `<system-out>` and `<system-err>`, attached with
  `--attach-output`.
- **Timestamps and durations**: UTC with a `Z`, and `time` in seconds.
- **Separator**: keep Vitest's default ancestor separator, `>` with a space on each side. A changed
  `ancestorSeparator` (Vitest 5) changes the titles, so the keys change too.

### Generic JUnit

Any other tool that writes JUnit XML (a `<testsuites>` or `<testsuite>` root with `<testcase>`
elements) is read as `generic`:

- **Identity**: the classname, then the name. A classname that is empty, or that the name repeats,
  is left out: the name equals it, or starts with it followed by a space, `.`, `::`, `/` or `#`.
  So `Cart` is left out of `Cart adds`, but kept for `CartTest adds`: the two keep their own keys.
  pytest and Surefire follow the same rule.
- **Suites**: the classname. Nested `<testsuite>` elements are read too.

```xml
<testsuites>
  <testsuite name="api" timestamp="2026-09-29T14:05:00Z">
    <testcase classname="api.orders" name="lists orders" time="0.12"/>
    <testcase classname="api.orders" name="rejects an unknown order" time="0.03">
      <error message="HTTP 500">GET /orders/42 answered 500</error>
    </testcase>
    <testcase classname="" name="health check" time="0.01"/>
  </testsuite>
</testsuites>
```

<!-- dry-run: --error-status blocked -->

```text
passed	-	api.orders > lists orders
blocked	-	api.orders > rejects an unknown order
passed	-	health check
Total: 3 results from 1 file (2 passed, 0 failed, 0 skipped, 1 blocked)
```

### Commands of other tools

These write a report that is read as `generic`:

| Tool                  | Command                                                                                    | Needs                                             |
| --------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| RSpec                 | `bundle exec rspec --format progress --format RspecJunitFormatter --out reports/rspec.xml` | the gem `rspec_junit_formatter`                   |
| PHPUnit               | `vendor/bin/phpunit --log-junit reports/phpunit.xml`                                       | nothing                                           |
| Pest                  | `vendor/bin/pest --log-junit reports/pest.xml`                                             | nothing                                           |
| NUnit, xUnit, MSTest  | `dotnet test --logger "junit;LogFilePath=reports/{assembly}.xml"`                          | the package `JunitXml.TestLogger` in each project |
| Robot Framework       | `robot --outputdir reports --xunit robot.xml tests`                                        | nothing                                           |
| Gradle                | `./gradlew test`, which writes `build/test-results/test/*.xml`                             | nothing                                           |
| GoogleTest            | `./cart_test --gtest_output=xml:reports/cart.xml`                                          | nothing                                           |
| CTest                 | `ctest --output-junit reports/ctest.xml`                                                   | CMake 3.21                                        |
| Swift Testing, XCTest | `swift test --xunit-output reports/swift.xml`                                              | nothing                                           |
| Mocha                 | `npx mocha --reporter mocha-junit-reporter --reporter-options mochaFile=reports/mocha.xml` | the package `mocha-junit-reporter`                |

## Repeat new tests

When a project repeats new tests (its stability settings), `probara run` does it for any tool that
writes JUnit. `--repeat-command` is the command that runs **one** test. Once the main command ends, it
runs for each test of the `--junit` report that the project does not know yet, 10, 5, 3 or 2 times by
how long the test took, as the project says:

```text
probara run --junit reports/pytest.xml --repeat-command 'pytest "{id}" --junitxml={report}' -- pytest --junitxml=reports/pytest.xml
```

| Tool    | `--repeat-command`                                                                                          |
| ------- | ----------------------------------------------------------------------------------------------------------- |
| pytest  | `pytest "{id}" --junitxml={report}`                                                                         |
| Go      | `gotestsum --junitfile {report} -- -count=1 -run "{id}" {class}`                                            |
| RSpec   | `bundle exec rspec "{file}" --example-matches "^{name:regex}$" --format RspecJunitFormatter --out {report}` |
| PHPUnit | `vendor/bin/phpunit --filter "/::{name:regex}$/" --log-junit {report} "{file}"`                             |
| Gradle  | `./gradlew test --rerun --tests "{id}"` (Gradle 7.6)                                                        |
| Maven   | `mvn test "-Dtest={id}"`                                                                                    |

Quote the whole command with single quotes in a POSIX shell, so that it does not read `$`.

| Placeholder | Stands for                                                                                                                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{id}`      | What the tool selects a test by: `tests/test_cart.py::TestCart::test_pays` for pytest, `^TestCart$/^pays$` for Go, `acme.CartTest#pays` for Surefire, `<class>.<name>` for the rest |
| `{name}`    | The `name` of the testcase                                                                                                                                                          |
| `{class}`   | Its `classname`                                                                                                                                                                     |
| `{file}`    | Its `file`; for pytest, the file of its module                                                                                                                                      |
| `{report}`  | A new JUnit file for the repeat. Without it, the files of `--junit` that the repeat writes are read                                                                                 |

`{name:regex}` (and the same for the others) escapes the value for a regular expression.

- **No shell runs it**: the command is split into arguments first, and a name stays inside the argument
  its placeholder is in, whatever it holds. So `&&`, `|` and `$VARIABLE` mean nothing here: put them in a
  script and start that. A placeholder in the script of a shell (`sh -c "... {name}"`) is an error.
- **On Windows**, a `.bat` or `.cmd` file (`gradlew.bat`, `mvn.cmd`) cannot take a quote: a test with one in
  its name is not repeated, with a warning. The same goes for a name that would read as an option.
- **The exit code**: a new test that passed at least once does not fail the job, unless the project says
  that a flaky new test does. One that never passed does, and so does any other failure.
- **Only a known pass counts**: a repeat that skips the test, writes no report, does not hold the test in it,
  crashes, or exits with an error although the test passed is no pass. A warning says which.
- **Opt out** of repeats with `--repeat-exclude "Cart.pays*"`: the whole name of the test, or
  `<class>.<name>`, where `*` stands for any text. Repeat it for more patterns. `PROBARA_REPEAT_NEW_TESTS=0`
  turns repeats off for a run.
- A test without a `time` in the report is not repeated, nor two testcases of one name. Nothing is when too
  many tests look new at once.
- `--dry-run` repeats too, and sends nothing.

## See also

- [Linking tests to cases](linking.md): ids in names and properties.
- [Attachments](attachments.md): files and output from the reports.
- [The automation key v1](https://github.com/cynch-me/probara-sdk/blob/main/packages/core/README.md#the-automation-key-v1).
