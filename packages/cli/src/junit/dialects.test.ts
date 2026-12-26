import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { buildAutomationKey, toReportEntry, type TestResultInput } from '@probara/core';
import { describe, expect, it } from 'vitest';
import { FIXTURES_DIR, fixturePath, fixtureXmlFiles } from '../../test/fixtures.js';
import { junitToResults, type JUnitToResultsOptions } from './to-results.js';

function convert(path: string, options: Partial<JUnitToResultsOptions> = {}) {
  return junitToResults(readFileSync(path, 'utf8'), {
    filePath: path,
    projectCodes: ['PRB'],
    ...options,
  });
}

function keyOf(result: TestResultInput): string {
  return buildAutomationKey(result.identity, { rootDir: FIXTURES_DIR });
}

function find(results: readonly TestResultInput[], key: string): TestResultInput {
  const matches = results.filter((result) => keyOf(result) === key);
  expect(matches, `one result with the key ${key}`).toHaveLength(1);
  return matches[0] as TestResultInput;
}

function entryOf(result: TestResultInput) {
  const { entry, warnings } = toReportEntry(result, { rootDir: FIXTURES_DIR });
  expect(warnings).toEqual([]);
  return entry;
}

function expectEverySendable(results: readonly TestResultInput[]): void {
  for (const result of results) expect(() => entryOf(result)).not.toThrow();
}

describe('every fixture', () => {
  const files = [
    'jest',
    'pytest',
    'playwright',
    'gotestsum',
    'cypress-junit',
    'cypress-builtin-junit',
  ]
    .flatMap((dialect) => fixtureXmlFiles(dialect))
    .concat(
      ['surefire-reports', 'surefire-reports-rerun', 'surefire-reports-phrased'].flatMap((folder) =>
        fixtureXmlFiles('surefire', folder),
      ),
    );

  it.each(files.map((file) => [file.slice(FIXTURES_DIR.length).replaceAll('\\', '/'), file]))(
    '%s is detected and converts into sendable results',
    (name, file) => {
      const { dialect, results, warnings } = convert(file, { attachOutput: true });
      // Cypress's built-in `junit` reporter writes the cypress-junit dialect.
      const folder = name.split('/')[0];
      expect(dialect).toBe(folder === 'cypress-builtin-junit' ? 'cypress-junit' : folder);
      expect(results.length).toBeGreaterThan(0);
      expect(warnings).toEqual([]);
      expectEverySendable(results);
    },
  );
});

describe('jest (jest-junit)', () => {
  const file = fixturePath('jest', 'junit.xml');

  it('uses the name alone, since classname duplicates it, and links the ids in it', () => {
    const { dialect, results } = convert(file);
    expect(dialect).toBe('jest');
    expect(results).toHaveLength(10);

    const linked = find(results, 'login logs in with a valid password');
    expect(linked).toMatchObject({
      caseDisplayId: 'PRB-12',
      status: 'passed',
      durationMs: 1,
      suitePath: ['login'],
    });
    expect(entryOf(linked)).toMatchObject({
      title: 'login logs in with a valid password',
      // jest-junit writes UTC without an offset.
      executedAt: '2026-09-29T18:47:29.000Z',
    });

    // A test outside any describe: leading space, suite named "undefined".
    const topLevel = find(results, 'top-level test outside any describe');
    expect(topLevel.caseDisplayId).toBe('PRB-13');
    expect(entryOf(topLevel).suitePath).toBeUndefined();
  });

  it('maps a bare failure and a skip', () => {
    const { results } = convert(file);

    const failed = find(results, 'login rejects a wrong password');
    expect(failed.status).toBe('failed');
    expect(entryOf(failed).notes).toMatch(/^Error: expect\(received\)\.toBe\(expected\)/);
    expect(find(results, 'login crashes on an unexpected exception').status).toBe('failed');

    const skipped = find(results, 'login supports SSO (skipped: SSO provider not configured)');
    expect(skipped.status).toBe('skipped');
    expect(skipped.notes).toBeUndefined();
  });

  it('puts the file first in the key when jest-junit adds the file attribute', () => {
    const { results } = convert(fixturePath('jest', 'junit-add-file-attribute.xml'));

    const linked = find(
      results,
      'src/__tests__/login.test.js > login logs in with a valid password',
    );
    expect(linked.caseDisplayId).toBe('PRB-12');
    expect(entryOf(linked).suitePath).toEqual(['src/__tests__/login.test.js']);
    find(results, 'src/__tests__/top-level.test.js > top-level test outside any describe');
  });

  it('never attaches suite-level console output to a test', () => {
    const { results } = convert(fixturePath('jest', 'junit-include-console-output.xml'), {
      attachOutput: true,
    });
    expect(results.flatMap((result) => result.attachments ?? [])).toEqual([]);
  });
});

describe('pytest', () => {
  const file = fixturePath('pytest', 'junit.xml');

  it('builds the key from classname and name, and the suites from the module path', () => {
    const { dialect, results } = convert(file);
    expect(dialect).toBe('pytest');
    expect(results).toHaveLength(13);

    const nested = find(
      results,
      'tests.test_login.TestSession.TestRefresh > test_renews_the_token_before_expiry',
    );
    expect(nested).toMatchObject({
      status: 'passed',
      durationMs: 0,
      suitePath: ['tests', 'test_login', 'TestSession', 'TestRefresh'],
    });
    expect(entryOf(nested)).toMatchObject({
      title: 'test_renews_the_token_before_expiry',
      executedAt: '2026-09-29T18:48:02.212Z',
    });
  });

  it('links a record_property id and a name token, and ignores a lowercase lookalike', () => {
    const { results } = convert(file);

    expect(find(results, 'tests.test_login > test_records_a_probara_case_property')).toMatchObject({
      caseDisplayId: 'PRB-13',
    });
    const parameterized = find(
      results,
      'tests.test_login > test_unicode_parameter_ids[accepts caf\\xe9]',
    );
    expect(parameterized.caseDisplayId).toBe('PRB-14');
    expect(entryOf(parameterized).title).toBe('test_unicode_parameter_ids[accepts caf\\xe9]');
    expect(
      find(results, 'tests.test_login > test_prb_12_logs_in_with_a_valid_password').caseDisplayId,
    ).toBeUndefined();
  });

  it('maps failures, a setup error (blocked on request) and a skip with its reason', () => {
    const { results } = convert(file);

    const failed = find(results, 'tests.test_login > test_rejects_a_wrong_password');
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatchObject({
      message: expect.stringMatching(/^AssertionError: assert 'denied' == 'granted'/) as string,
      stack: expect.stringContaining('tests/test_login.py:12: AssertionError') as string,
    });
    expect(find(results, 'tests.test_login > test_errors_in_fixture_setup').status).toBe('failed');
    expect(find(results, 'tests.test_login > test_supports_sso')).toMatchObject({
      status: 'skipped',
      notes: 'Skipped: SSO provider not configured',
    });

    const blocked = convert(file, { errorStatus: 'blocked' }).results;
    expect(find(blocked, 'tests.test_login > test_errors_in_fixture_setup').status).toBe('blocked');
    expect(find(blocked, 'tests.test_login > test_rejects_a_wrong_password').status).toBe('failed');
  });

  it('builds the same keys under junit_family=xunit1, which adds a file attribute', () => {
    const xunit2 = convert(file).results.map(keyOf);
    const xunit1 = convert(fixturePath('pytest', 'junit-xunit1.xml')).results.map(keyOf);
    expect(xunit1).toEqual(xunit2);
  });

  it('attaches the captured output of junit_logging=all on request', () => {
    const logging = fixturePath('pytest', 'junit-logging-all.xml');
    expect(convert(logging).results.flatMap((result) => result.attachments ?? [])).toEqual([]);

    const { results } = convert(logging, { attachOutput: true });
    const printed = find(results, 'tests.test_login > test_prints_to_stdout_and_stderr');
    expect(printed.attachments).toEqual([
      {
        name: 'system-out.txt',
        contentType: 'text/plain',
        body: expect.stringContaining('hello from stdout') as string,
      },
      {
        name: 'system-err.txt',
        contentType: 'text/plain',
        body: expect.stringContaining('hello from stderr') as string,
      },
    ]);
    // A skipped test gets its output pair twice: still one file each.
    expect(find(results, 'tests.test_login > test_supports_sso').attachments).toHaveLength(2);
  });
});

describe('playwright', () => {
  const file = fixturePath('playwright', 'junit.xml');

  it('splits the name into describes and title, with the project as a parameter', () => {
    const { dialect, results } = convert(file);
    expect(dialect).toBe('playwright');
    expect(results).toHaveLength(13);

    const linked = find(results, 'login.spec.js > login > logs in with a valid password');
    expect(linked).toMatchObject({ caseDisplayId: 'PRB-12', status: 'passed', durationMs: 3 });
    expect(entryOf(linked)).toMatchObject({
      title: 'logs in with a valid password',
      suitePath: ['login.spec.js', 'login'],
      executedAt: '2026-09-29T18:49:25.039Z',
      parameters: { project: 'node' },
      contextParameters: ['project'],
    });
    find(results, 'login.spec.js > login > session > refresh > renews the token before expiry');
    expect(find(results, 'login.spec.js > top-level test outside any describe').caseDisplayId).toBe(
      'PRB-14',
    );
    expect(
      find(results, 'login.spec.js > login > records a probara case annotation').caseDisplayId,
    ).toBe('PRB-13');
  });

  it('maps expect failures, thrown errors and a skip reason from its property', () => {
    const { results } = convert(file);

    const failed = find(results, 'login.spec.js > login > rejects a wrong password');
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatchObject({
      message: 'expect(received).toBe(expected) // Object.is equality',
    });
    expect(find(results, 'login.spec.js > login > crashes on an unexpected exception').status).toBe(
      'failed',
    );

    const skipped = find(results, 'login.spec.js > login > supports SSO');
    expect(skipped).toMatchObject({
      status: 'skipped',
      notes: 'Skipped: SSO provider not configured',
    });
    expect(skipped.durationMs).toBeUndefined();
  });

  it('attaches the files of [[ATTACHMENT|…]] lines as absolute paths', () => {
    const { results } = convert(file);

    const attached = find(results, 'login.spec.js > login > attaches a file and a body');
    expect(attached.attachments).toEqual([
      {
        path: fixturePath(
          'playwright',
          'test-results/login-login-attaches-a-file-and-a-body-node/attachments/screenshot-d516c9e4c216254ec17b0ad7165692625a123858.png',
        ),
        contentType: 'image/png',
      },
      {
        path: fixturePath(
          'playwright',
          'test-results/login-login-attaches-a-file-and-a-body-node/attachments/server-log-acf9bee243e170b80ecf4d637ac2ea2191373daa.txt',
        ),
        contentType: 'text/plain',
      },
    ]);
    const paths = results.flatMap((result) => result.attachments ?? []).map((a) => a.path ?? '');
    expect(paths).toHaveLength(7);
    for (const path of paths) {
      expect(isAbsolute(path)).toBe(true);
      expect(existsSync(path)).toBe(true);
    }
  });

  it('attaches stdout and stderr without the attachment lines on request', () => {
    const { results } = convert(file, { attachOutput: true });

    expect(
      find(results, 'login.spec.js > login > prints to stdout and stderr').attachments,
    ).toEqual([
      {
        name: 'system-out.txt',
        contentType: 'text/plain',
        body: 'hello from stdout\nraw stdout line\n',
      },
      {
        name: 'system-err.txt',
        contentType: 'text/plain',
        body: 'hello from stderr\nraw stderr line\n',
      },
    ]);
    // Only attachment lines: no output file.
    expect(
      find(results, 'login.spec.js > login > attaches a file and a body').attachments,
    ).toHaveLength(2);
  });

  it('builds the same keys with retries, with a result per attempt', () => {
    const retries = fixturePath('playwright', 'junit-include-retries.xml');
    const { results, finals } = convert(retries);
    expect(finals.map(keyOf)).toEqual(convert(file).results.map(keyOf));

    const attemptsOf = (key: string) => results.filter((result) => keyOf(result) === key);
    const [first, second] = attemptsOf('login.spec.js > login > is flaky and passes on retry');
    expect(first).toMatchObject({ status: 'failed', attempt: 1 });
    expect(entryOf(first as TestResultInput).error?.message).toContain('expect(received)');
    expect(second).toMatchObject({ status: 'passed', attempt: 2 });
    expect(finals).toContain(second);

    const failed = attemptsOf('login.spec.js > login > rejects a wrong password');
    expect(failed).toMatchObject([
      { status: 'failed', attempt: 1 },
      { status: 'failed', attempt: 2 },
    ]);
    // The retry's error context sits inside its attempt: still attached.
    expect(failed[0]?.attachments).toHaveLength(2);
    expect(failed[1]).not.toHaveProperty('attachments');
  });
});

describe('surefire', () => {
  const reports = (folder: string) =>
    fixtureXmlFiles('surefire', folder).flatMap((path) => convert(path).results);

  it('builds the key from the class and the method, and the suites from the class nesting', () => {
    const results = reports('surefire-reports');
    expect(results).toHaveLength(11);

    const nested = find(
      results,
      'me.probara.fixture.LoginTest$Session$Refresh > renewsTheTokenBeforeExpiry',
    );
    expect(nested).toMatchObject({
      status: 'passed',
      durationMs: 0,
      suitePath: ['me.probara.fixture.LoginTest', 'Session', 'Refresh'],
    });
    expect(nested.startedAt).toBeUndefined();
    expect(entryOf(nested).title).toBe('renewsTheTokenBeforeExpiry');
    expect(
      find(results, 'me.probara.fixture.LoginTest > usernameLength(String, int)[1]').suitePath,
    ).toEqual(['me.probara.fixture.LoginTest']);
  });

  it('maps failures, errors and a skip reason', () => {
    const results = reports('surefire-reports');

    const failed = find(results, 'me.probara.fixture.LoginTest > rejectsAWrongPassword');
    expect(failed).toMatchObject({ status: 'failed', durationMs: 2 });
    expect(failed.error).toMatchObject({
      message: 'password check ==> expected: <granted> but was: <denied>',
    });
    expect(
      find(results, 'me.probara.fixture.LoginTest > crashesOnAnUnexpectedException').status,
    ).toBe('failed');
    expect(find(results, 'me.probara.fixture.LoginTest > supportsSso')).toMatchObject({
      status: 'skipped',
      notes: 'Skipped: SSO provider not configured',
    });
    expect(find(results, 'me.probara.fixture.FlakyTest > passesOnTheSecondAttempt').status).toBe(
      'failed',
    );
  });

  it('links an id in a display name', () => {
    const results = reports('surefire-reports-phrased');
    expect(
      find(results, 'me.probara.fixture.LoginTest > logs in with a valid password').caseDisplayId,
    ).toBe('PRB-12');
  });

  it('has a result per attempt of a flaky and of a rerun test', () => {
    const results = reports('surefire-reports-rerun');
    const attemptsOf = (key: string) => results.filter((result) => keyOf(result) === key);

    expect(attemptsOf('me.probara.fixture.FlakyTest > passesOnTheSecondAttempt')).toMatchObject([
      {
        status: 'failed',
        attempt: 1,
        error: {
          message: 'fails on the first attempt only ==> expected: <true> but was: <false>',
          type: 'org.opentest4j.AssertionFailedError',
        },
      },
      { status: 'passed', attempt: 2 },
    ]);
    expect(attemptsOf('me.probara.fixture.LoginTest > rejectsAWrongPassword')).toMatchObject([
      { status: 'failed', attempt: 1, durationMs: expect.any(Number) as number },
      { status: 'failed', attempt: 2 },
      { status: 'failed', attempt: 3 },
    ]);
  });

  it('attaches per-test output on request', () => {
    const [login] = fixtureXmlFiles('surefire', 'surefire-reports').filter((path) =>
      path.endsWith('LoginTest.xml'),
    );
    const { results } = convert(login ?? '', { attachOutput: true });
    expect(
      find(results, 'me.probara.fixture.LoginTest > printsToStdoutAndStderr').attachments,
    ).toEqual([
      { name: 'system-out.txt', contentType: 'text/plain', body: 'hello from stdout\n' },
      { name: 'system-err.txt', contentType: 'text/plain', body: 'hello from stderr\n' },
    ]);
  });
});

describe('gotestsum', () => {
  const file = fixturePath('gotestsum', 'junit.xml');

  it('builds the key from the package and the subtest path, dropping parent tests', () => {
    const { dialect, results } = convert(file);
    expect(dialect).toBe('gotestsum');
    // 16 testcases, minus the parents TestLogin, TestLogin/session and TestUsernameLength.
    expect(results).toHaveLength(13);
    const keys = results.map(keyOf);
    expect(keys).not.toContain('example.com/probarafixture/auth > TestLogin');
    expect(keys).not.toContain('example.com/probarafixture/auth > TestLogin > session');
    expect(keys).not.toContain('example.com/probarafixture/auth > TestUsernameLength');

    const linked = find(
      results,
      'example.com/probarafixture/auth > TestLogin > logs_in_with_a_valid_password',
    );
    expect(linked).toMatchObject({ caseDisplayId: 'PRB-12', status: 'passed', durationMs: 0 });
    expect(entryOf(linked)).toMatchObject({
      title: 'logs_in_with_a_valid_password',
      suitePath: ['example.com/probarafixture/auth', 'TestLogin'],
      executedAt: '2026-09-29T18:51:54.000Z',
    });
    find(
      results,
      'example.com/probarafixture/auth > TestLogin > session > refresh_renews_the_token_before_expiry',
    );
    find(results, 'example.com/probarafixture/auth > TestUsernameLength > alice');
  });

  it('maps failures, a panic and skip reasons from the test output', () => {
    const { results } = convert(file);

    const failed = find(results, 'example.com/probarafixture/auth > TestRejectsAWrongPassword');
    expect(failed.status).toBe('failed');
    expect(entryOf(failed).notes).toBe(
      '=== RUN   TestRejectsAWrongPassword\n    auth_test.go:17: Login("wrong") = false, want true\n--- FAIL: TestRejectsAWrongPassword (0.00s)',
    );
    expect(
      entryOf(find(results, 'example.com/probarafixture/billing > TestCrashesOnAnUnexpectedPanic'))
        .notes,
    ).toContain('panic: assignment to entry in nil map');
    expect(find(results, 'example.com/probarafixture/auth > TestSupportsSSO')).toMatchObject({
      status: 'skipped',
      notes: 'Skipped: SSO provider not configured',
    });
    expect(
      find(results, 'example.com/probarafixture/auth > TestLogin > skipped_subtest').notes,
    ).toBe('Skipped: not implemented yet');
  });

  const goReport = (...testcases: [name: string, output?: string][]) =>
    junitToResults(
      `<testsuites><testsuite name="p" tests="${testcases.length}" failures="${testcases.filter(([, output]) => output !== undefined).length}">
<properties><property name="go.version" value="go1.26.1"/></properties>
${testcases
  .map(
    ([name, output]) =>
      `<testcase classname="p" name="${name}" time="0.01">${output === undefined ? '' : `<failure message="Failed" type="">=== RUN   ${name}&#xA;${output}--- FAIL: ${name} (0.00s)&#xA;</failure>`}</testcase>`,
  )
  .join('\n')}
</testsuite></testsuites>`,
      { filePath: 'go.xml' },
    ).finals.map((result) => [keyOf(result), result.status]);
  const SUB = '    p_test.go:5: sub broke&#xA;';

  // The output of each test is what `go test -json` of Go 1.26.1 says is its own.
  it.each([
    ['an error of its own', '    p_test.go:6: parent broke&#xA;'],
    ['a panic', 'panic: boom [recovered, repanicked]&#xA;&#xA;goroutine 18 [running]:&#xA;'],
  ])('keeps a parent that failed with %s although a subtest failed too', (_name, output) => {
    expect(goReport(['T/sub', SUB], ['T', output])).toEqual([
      ['p > T > sub', 'failed'],
      ['p > T', 'failed'],
    ]);
  });

  it('keeps every level that failed by itself, and drops one that failed for its subtests', () => {
    const leaf = '    p_test.go:14: leaf broke&#xA;';
    const mid = '    p_test.go:15: mid broke&#xA;';
    expect(goReport(['T/mid/leaf', leaf], ['T/mid', mid], ['T', ''])).toEqual([
      ['p > T > mid > leaf', 'failed'],
      ['p > T > mid', 'failed'],
    ]);
  });

  it('takes a parent that passed when it ran again for passed', () => {
    const own = '    p_test.go:6: parent broke&#xA;';
    expect(goReport(['T/sub', SUB], ['T', own], ['T/sub'], ['T'])).toEqual([
      ['p > T > sub', 'passed'],
      ['p > T', 'passed'],
    ]);
  });

  it('uses the short package names when gotestsum writes them', () => {
    const { results } = convert(fixturePath('gotestsum', 'junit-short-names.xml'));
    expect(results).toHaveLength(13);
    find(results, 'auth > TestLogin > logs_in_with_a_valid_password');
    find(results, 'billing > TestChargesTheCard');
  });
});

describe('cypress-junit', () => {
  const flaky = fixturePath('cypress-junit', 'junit-flaky.xml');
  const rootOnly = fixturePath('cypress-junit', 'junit-root-only.xml');

  it('keys each test by its spec and its full title, one segment, and links the ids in it', () => {
    const { dialect, results } = convert(flaky);
    expect(dialect).toBe('cypress-junit');
    expect(results).toHaveLength(8);

    expect(results.map(keyOf)).toEqual([
      'cypress/e2e/flaky.cy.js > top level in spec',
      'cypress/e2e/flaky.cy.js > Flaky passes first time',
      'cypress/e2e/flaky.cy.js > Flaky rejects a wrong password',
      'cypress/e2e/flaky.cy.js > Flaky crashes on an unexpected exception',
      'cypress/e2e/flaky.cy.js > Flaky supports SSO (skipped: SSO provider not configured)',
      'cypress/e2e/flaky.cy.js > Flaky accepts café',
      'cypress/e2e/flaky.cy.js > Flaky accepts café and ñandú',
      // The nested describes are suites of their own, after the one that holds the rest.
      'cypress/e2e/flaky.cy.js > Flaky session refresh renews the token before expiry',
    ]);
    // The key is the one the Cypress reporter builds: the spec path and the full title alone.
    expect(keyOf(results[0] as TestResultInput)).toBe(
      buildAutomationKey(
        { file: 'cypress/e2e/flaky.cy.js', titlePath: ['top level in spec'] },
        { rootDir: FIXTURES_DIR },
      ),
    );
  });

  it('reads the ids out of the full title, and leaves the suites to the file alone', () => {
    const { results } = convert(flaky);

    const linked = find(results, 'cypress/e2e/flaky.cy.js > Flaky accepts café');
    expect(linked).toMatchObject({
      caseDisplayId: 'PRB-12',
      status: 'passed',
      durationMs: 8,
      // UTC without an offset: cypress-junit writes the timestamp that way, like jest-junit.
      startedAt: '2026-10-05T07:01:58Z',
    });
    expect(entryOf(linked)).toMatchObject({ executedAt: '2026-10-05T07:01:58.000Z' });
    // No suite path of its own: a created case goes under the spec, the describes are gone.
    expect(linked.suitePath).toBeUndefined();
    expect(entryOf(linked).suitePath).toEqual(['cypress/e2e/flaky.cy.js']);
    expect(find(results, 'cypress/e2e/flaky.cy.js > Flaky accepts café and ñandú').status).toBe(
      'passed',
    );
  });

  it('maps a failed assertion, a thrown error and a skip of it.skip', () => {
    const { results } = convert(flaky);

    const failed = find(results, 'cypress/e2e/flaky.cy.js > Flaky rejects a wrong password');
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatchObject({
      message: "expected 'denied' to equal 'granted'",
      stack: expect.stringContaining(
        'webpack://probara-fixture-cypress-junit/./cypress/e2e/flaky.cy.js:9:24',
      ) as string,
    });
    expect(
      find(results, 'cypress/e2e/flaky.cy.js > Flaky crashes on an unexpected exception').error,
    ).toMatchObject({ message: "Cannot read properties of undefined (reading 'token')" });

    // it.skip has no reason argument: <skipped/> carries none.
    const skipped = find(
      results,
      'cypress/e2e/flaky.cy.js > Flaky supports SSO (skipped: SSO provider not configured)',
    );
    expect(skipped).toMatchObject({ status: 'skipped' });
    expect(skipped.notes).toBeUndefined();
  });

  it('keys the tests that live in the root suite of their spec too', () => {
    const { dialect, results } = convert(rootOnly);
    expect(dialect).toBe('cypress-junit');
    expect(results.map(keyOf)).toEqual([
      'cypress/e2e/root-only.cy.js > runs in the root suite',
      'cypress/e2e/root-only.cy.js > fails in the root suite',
    ]);
    expect(find(results, 'cypress/e2e/root-only.cy.js > fails in the root suite').status).toBe(
      'failed',
    );
  });
});

describe("Cypress's built-in junit reporter", () => {
  // What a send would carry for each test, minus the time it took and the stack: both reports come
  // from the same specs, but from separate runs and under separate package names.
  const sent = (dialect: string, spec: string) =>
    convert(fixturePath(dialect, `junit-${spec}.xml`)).results.map((result) => ({
      key: keyOf(result),
      status: result.status,
      caseDisplayId: result.caseDisplayId,
      suitePath: entryOf(result).suitePath,
      messages: [result.error ?? []]
        .flat()
        .map((error) => (typeof error === 'string' ? error : error.message)),
    }));

  it.each(['flaky', 'root-only'])(
    'is read as cypress-junit, and %s sends what the cypress-junit report of it sends',
    (spec) => {
      const { dialect } = convert(fixturePath('cypress-builtin-junit', `junit-${spec}.xml`));
      expect(dialect).toBe('cypress-junit');
      expect(sent('cypress-builtin-junit', spec)).toEqual(sent('cypress-junit', spec));
    },
  );

  it('keys, links, fails and skips each test like cypress-junit', () => {
    const { results } = convert(fixturePath('cypress-builtin-junit', 'junit-flaky.xml'));
    expect(
      results.map((result) => [keyOf(result), result.status, result.caseDisplayId ?? null]),
    ).toEqual([
      ['cypress/e2e/flaky.cy.js > top level in spec', 'passed', null],
      ['cypress/e2e/flaky.cy.js > Flaky passes first time', 'passed', null],
      ['cypress/e2e/flaky.cy.js > Flaky rejects a wrong password', 'failed', null],
      ['cypress/e2e/flaky.cy.js > Flaky crashes on an unexpected exception', 'failed', null],
      [
        'cypress/e2e/flaky.cy.js > Flaky supports SSO (skipped: SSO provider not configured)',
        'skipped',
        null,
      ],
      ['cypress/e2e/flaky.cy.js > Flaky accepts café', 'passed', 'PRB-12'],
      ['cypress/e2e/flaky.cy.js > Flaky accepts café and ñandú', 'passed', null],
      [
        'cypress/e2e/flaky.cy.js > Flaky session refresh renews the token before expiry',
        'passed',
        null,
      ],
    ]);
  });
});

describe('vitest', () => {
  const VERSIONS = ['3.2.7', '4.1.11', '5.0.3'] as const;

  /** The report of one Vitest major: its built-in junit reporter, with or without addFileAttribute. */
  const report = (version: string, addFileAttribute = false) =>
    fixturePath(
      'vitest',
      addFileAttribute ? `junit-${version}-add-file-attribute.xml` : `junit-${version}.xml`,
    );

  it.each(fixtureXmlFiles('vitest').map((file) => [file.slice(FIXTURES_DIR.length), file]))(
    '%s is detected as vitest and converts into sendable results',
    (name, file) => {
      const { dialect, results, warnings } = convert(file, { attachOutput: true });
      expect(dialect).toBe('vitest');
      expect(results.length).toBeGreaterThan(0);
      expectEverySendable(results);
      // Only Vitest 5 writes unhandled errors: its suite is left out, with one warning.
      const unhandled = name.includes('5.0.3')
        ? [expect.stringContaining('left out 1') as string]
        : [];
      expect(warnings).toEqual(unhandled);
    },
  );

  it('keys each test by its file and its title path, every describe included', () => {
    const { results } = convert(report('3.2.7'));
    expect(results.map(keyOf)).toEqual([
      'tests/background.test.ts > starts a timer that throws later',
      'tests/broken-import.test.ts > tests/broken-import.test.ts',
      'tests/cart.test.ts > cart > adds an item',
      'tests/cart.test.ts > cart > removes an item',
      'tests/checkout.test.ts > checkout > accepts café and ñandú',
      'tests/checkout.test.ts > checkout > rejects a wrong coupon',
      'tests/checkout.test.ts > checkout > crashes on an unexpected exception',
      'tests/checkout.test.ts > checkout > supports SSO',
      'tests/checkout.test.ts > checkout > session > renews the token before expiry',
      'tests/checkout.test.ts > checkout > session > expired > signs the user out',
      'tests/checkout.test.ts > checkout > username alice has length 5',
      'tests/checkout.test.ts > checkout > username bob has length 3',
      'tests/checkout.test.ts > checkout > still rejects a known bad coupon',
      'tests/checkout.test.ts > checkout > expected to fail, but passes',
      'tests/checkout.test.ts > checkout > collects every soft failure',
      'tests/checkout.test.ts > checkout > passes on its third attempt',
      'tests/checkout.test.ts > checkout > fails on every attempt',
      'tests/orders.test.ts > orders > lists the orders',
      'tests/orders.test.ts > orders',
    ]);
  });

  it('maps every outcome: .only, skip and todo, test.fails, expect.soft, retries, both file errors', () => {
    const { results } = convert(report('3.2.7'));
    expect(results.map((result) => result.status)).toEqual([
      'passed', // background: its timer fails after the test, which is not this test's failure
      'failed', // broken-import: the file does not import
      'passed', // cart: the .only test
      'skipped', // cart: the test .only filters out
      'passed', // checkout: accepts café and ñandú
      'failed', // rejects a wrong coupon
      'failed', // crashes on an unexpected exception
      'skipped', // it.skip
      'passed', // session renews the token
      'skipped', // it.todo in a nested describe
      'passed', // test.each, alice
      'passed', // test.each, bob
      'passed', // test.fails that throws: the expected failure
      'failed', // test.fails that passes: Vitest reports it as a failure
      'failed', // expect.soft with two failed assertions
      'passed', // passes on its third attempt
      'failed', // fails on every attempt
      'skipped', // orders: lists the orders, which beforeAll stopped
      'failed', // orders: the beforeAll failure, one testcase named after the suite
    ]);
  });

  it('reads the first failure of a test, the import error and the beforeAll error as they are', () => {
    const { results } = convert(report('3.2.7'));
    expect(
      find(results, 'tests/checkout.test.ts > checkout > rejects a wrong coupon').error,
    ).toMatchObject({ message: "expected 'expired' to be 'valid' // Object.is equality" });
    expect(
      find(results, 'tests/checkout.test.ts > checkout > collects every soft failure').error,
    ).toMatchObject({ message: 'expected 1 to be 2 // Object.is equality' });
    expect(
      find(results, 'tests/checkout.test.ts > checkout > expected to fail, but passes').error,
    ).toMatchObject({ message: 'Expect test to fail' });
    expect(
      find(results, 'tests/broken-import.test.ts > tests/broken-import.test.ts').error,
    ).toMatchObject({
      message: expect.stringContaining(
        "Cannot find module './discount-module-that-is-missing.js'",
      ) as string,
    });
    expect(find(results, 'tests/orders.test.ts > orders').error).toMatchObject({
      message: 'seed data is missing',
    });
  });

  it('keeps only the final state of a retried test, since Vitest writes no attempt', () => {
    const { results } = convert(report('3.2.7'));
    const third = find(results, 'tests/checkout.test.ts > checkout > passes on its third attempt');
    const every = find(results, 'tests/checkout.test.ts > checkout > fails on every attempt');
    expect(third).toMatchObject({ status: 'passed' });
    expect(third.notes).toBeUndefined();
    expect(every).toMatchObject({ status: 'failed' });
    expect(every.notes).toBeUndefined();
  });

  it('links the ids in the titles of the tests, and no other result', () => {
    const { results } = convert(report('3.2.7'));
    expect(
      results
        .filter((result) => result.caseDisplayId !== undefined)
        .map((result) => [keyOf(result), result.caseDisplayId]),
    ).toEqual([
      ['tests/cart.test.ts > cart > adds an item', 'PRB-13'],
      ['tests/checkout.test.ts > checkout > accepts café and ñandú', 'PRB-12'],
    ]);
  });

  it('keys the same tests the same on every major', () => {
    const keysAndStatuses = (version: string) =>
      convert(report(version)).results.map((result) => [keyOf(result), result.status]);
    expect(keysAndStatuses('4.1.11')).toEqual(keysAndStatuses('3.2.7'));
    expect(keysAndStatuses('5.0.3')).toEqual(keysAndStatuses('3.2.7'));
  });

  it('leaves Vitest 5 unhandled errors out: no result is keyed by one, and the 19 tests remain', () => {
    const keys = convert(report('5.0.3')).results.map(keyOf);
    expect(keys.filter((key) => key.startsWith('vitest unhandled errors'))).toEqual([]);
    expect(keys).toHaveLength(19);
  });

  it.each(VERSIONS)('keys the addFileAttribute report of %s like the default one', (version) => {
    expect(convert(report(version, true)).results.map(keyOf)).toEqual(
      convert(report(version)).results.map(keyOf),
    );
  });

  it.each(VERSIONS)(
    'reads the %s report through generic to the same keys, with two known differences',
    (version) => {
      const keysOf = (dialect: JUnitToResultsOptions['dialect']) =>
        convert(report(version), { dialect }).results.map(keyOf);
      const fromVitest = keysOf('vitest');
      const fromGeneric = keysOf('generic');
      // Vitest 5's unhandled errors are cases to generic, and not to the vitest dialect.
      const unhandled = fromGeneric.filter((key) => key.startsWith('vitest unhandled errors'));
      expect(unhandled).toEqual(
        version === '5.0.3'
          ? ['vitest unhandled errors > Uncaught Exception: the timer failed after the test ended']
          : [],
      );
      const tests = fromGeneric.filter((key) => !unhandled.includes(key));
      expect(fromVitest).toHaveLength(19);
      expect(tests).toHaveLength(fromVitest.length);
      // generic drops a classname that its name repeats, and Vitest names the import failure after
      // its file: that is the one test whose key generic reads shorter.
      expect(
        fromVitest
          .map((key, index) => [key, tests[index]])
          .filter(([vitestKey, genericKey]) => vitestKey !== genericKey),
      ).toEqual([
        [
          'tests/broken-import.test.ts > tests/broken-import.test.ts',
          'tests/broken-import.test.ts',
        ],
      ]);
    },
  );

  it('attaches the stdout and stderr of a test on request, and nothing otherwise', () => {
    const key = 'tests/checkout.test.ts > checkout > accepts café and ñandú';
    expect(find(convert(report('3.2.7')).results, key).attachments).toBeUndefined();
    expect(find(convert(report('3.2.7'), { attachOutput: true }).results, key).attachments).toEqual(
      [
        {
          name: 'system-out.txt',
          contentType: 'text/plain',
          body: expect.stringContaining('stdout from the checkout test') as string,
        },
        {
          name: 'system-err.txt',
          contentType: 'text/plain',
          body: expect.stringContaining('stderr from the checkout test') as string,
        },
      ],
    );
  });
});
