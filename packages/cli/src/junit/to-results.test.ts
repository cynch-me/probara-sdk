import { buildAutomationKey, type TestResultInput } from '@probara/core';
import { describe, expect, it } from 'vitest';
import { fixturePath, readFixture } from '../../test/fixtures.js';
import { JUnitParseError } from './parse.js';
import { junitToResults } from './to-results.js';

const keys = (results: readonly TestResultInput[]) =>
  results.map((result) => buildAutomationKey(result.identity, { rootDir: '/' }));

describe('junitToResults', () => {
  it('maps a report of an unknown tool with the generic dialect', () => {
    const { dialect, results } = junitToResults(
      `<testsuites><testsuite name="unit" timestamp="2026-09-29T10:00:00+02:00">
<testcase classname="com.example.CartTest" name="adds an item" time="1.5"/>
<testcase classname="Cart" name="Cart.removes an item"/>
<testcase name="has no classname"/>
</testsuite></testsuites>`,
      { filePath: 'report.xml' },
    );

    expect(dialect).toBe('generic');
    expect(keys(results)).toEqual([
      'com.example.CartTest > adds an item',
      'Cart.removes an item',
      'has no classname',
    ]);
    expect(results[0]).toMatchObject({
      status: 'passed',
      durationMs: 1500,
      startedAt: '2026-09-29T10:00:00+02:00',
      suitePath: ['com.example.CartTest'],
    });
    expect(results[2]?.suitePath).toBeUndefined();
  });

  it('drops the classname only when the name repeats it up to a separator', () => {
    const { results } = junitToResults(
      `<testsuite name="unit">
<testcase classname="Cart" name="CartTest adds"/>
<testcase classname="CartTest" name="CartTest adds"/>
<testcase classname="Cart" name="Cart"/>
<testcase classname="Cart" name="Cart::removes"/>
<testcase classname="Cart" name="Cart/clears"/>
<testcase classname="Cart" name="Cart#totals"/>
<testcase classname="Cart" name="Cart › checks out"/>
<testcase classname="Cart" name="Carton ships"/>
</testsuite>`,
      { filePath: 'report.xml' },
    );

    expect(keys(results)).toEqual([
      'Cart > CartTest adds',
      'CartTest adds',
      'Cart',
      'Cart::removes',
      'Cart/clears',
      'Cart#totals',
      'Cart › checks out',
      'Cart > Carton ships',
    ]);
    expect(new Set(keys(results)).size).toBe(results.length);
  });

  it('lets an explicit dialect win over detection', () => {
    const xml = readFixture('playwright', 'junit.xml');
    const { dialect, results } = junitToResults(xml, { filePath: 'junit.xml', dialect: 'generic' });

    expect(dialect).toBe('generic');
    expect(keys(results)).toContain(
      'login.spec.js > login › session › refresh › renews the token before expiry',
    );
  });

  it('fans a test with several ids out into one result per id, with the same key', () => {
    const { results } = junitToResults(
      `<testsuite name="s"><testcase classname="Cart" name="PRB-2 [PRB-3] adds an item">
<properties><property name="probara_case" value="PRB-1, PRB-2"/></properties>
<failure message="boom"/>
</testcase></testsuite>`,
      { filePath: 'report.xml', projectCodes: ['PRB'] },
    );

    expect(results.map((result) => result.caseDisplayId)).toEqual(['PRB-1', 'PRB-2', 'PRB-3']);
    expect(new Set(keys(results))).toEqual(new Set(['Cart > adds an item']));
    expect(results.every((result) => result.status === 'failed')).toBe(true);
  });

  it('builds the same key with and without an id in the name', () => {
    const toKey = (name: string) =>
      keys(
        junitToResults(`<testsuite><testcase classname="Cart" name="${name}"/></testsuite>`, {
          filePath: 'report.xml',
          projectCodes: ['PRB'],
        }).results,
      );

    expect(toKey('adds an item (PRB-7)')).toEqual(toKey('adds an item'));
    expect(toKey('@PRB-7 adds an item')).toEqual(toKey('adds an item'));
  });

  it('reads only property ids without a project code', () => {
    const { results } = junitToResults(
      `<testsuite><testcase classname="Cart" name="PRB-2 adds an item"><properties><property name="probara_case" value="PRB-1"/></properties></testcase></testsuite>`,
      { filePath: 'report.xml' },
    );

    expect(results.map((result) => result.caseDisplayId)).toEqual(['PRB-1']);
    expect(keys(results)).toEqual(['Cart > PRB-2 adds an item']);
  });

  it('keeps the name when it holds nothing but an id', () => {
    const { results } = junitToResults(
      `<testsuite><testcase classname="Cart" name="PRB-9"/></testsuite>`,
      { filePath: 'report.xml', projectCodes: ['PRB'] },
    );
    expect(results[0]).toMatchObject({ caseDisplayId: 'PRB-9' });
    expect(keys(results)).toEqual(['Cart > PRB-9']);
  });

  it('has a result per attempt of a flaky test, and a failure wins over an error', () => {
    const { results } = junitToResults(
      `<testsuite><testcase classname="Cart" name="flaky">
<flakyError><stackTrace>
  TimeoutError: gave up
    at cart.ts:3</stackTrace></flakyError>
<flakyFailure message="second"/>
</testcase>
<testcase classname="Cart" name="both"><error message="teardown"/><failure message="assertion"/></testcase>
</testsuite>`,
      { filePath: 'report.xml', errorStatus: 'blocked' },
    );

    expect(results).toMatchObject([
      { status: 'blocked', attempt: 1 },
      { status: 'failed', attempt: 2, error: { message: 'second' } },
      { status: 'passed', attempt: 3 },
      { status: 'failed', error: { message: 'assertion' } },
    ]);
    expect(results[0]?.error).toMatchObject({
      stack: expect.stringContaining('TimeoutError: gave up') as string,
    });
    expect(results[3]).not.toHaveProperty('attempt');
  });

  it('keeps a Go parent that failed on its own and drops the others', () => {
    const { results } = junitToResults(
      `<testsuites><testsuite name="example.com/shop" timestamp="2026-09-29T10:00:00Z">
<properties><property name="go.version" value="go1.27.1"/></properties>
<testcase classname="example.com/shop" name="TestCleanup" time="0.1"><failure message="Failed">cleanup failed</failure></testcase>
<testcase classname="example.com/shop" name="TestCleanup/runs" time="0.0"/>
<testcase classname="example.com/shop" name="TestCart" time="0.1"><failure message="Failed">--- FAIL</failure></testcase>
<testcase classname="example.com/shop" name="TestCart/adds" time="0.0"><failure message="Failed">want 1</failure></testcase>
<testcase classname="example.com/shop" name="TestCartSize" time="0.0"/>
<testcase classname="example.com/shop" name="TestPay" time="0.0"/>
<testcase classname="example.com/shop" name="TestPay/by_card" time="0.0"/>
</testsuite></testsuites>`,
      { filePath: 'report.xml' },
    );

    expect(keys(results)).toEqual([
      'example.com/shop > TestCleanup',
      'example.com/shop > TestCleanup > runs',
      'example.com/shop > TestCart > adds',
      'example.com/shop > TestCartSize',
      'example.com/shop > TestPay > by_card',
    ]);
    expect(results[0]).toMatchObject({ status: 'failed', error: { stack: 'cleanup failed' } });
  });

  it('attaches probara_attachment properties, next to the report or else in the working directory', () => {
    const report = fixturePath('playwright', 'report.xml');
    const cwd = fixturePath('playwright', 'source');
    const { results, warnings } = junitToResults(
      `<testsuite><testcase classname="Cart" name="adds"><properties>
<property name="probara_attachment" value="source/assets/server.log.txt"/>
<property name="probara_attachment" value="assets/pixel.png"/>
<property name="probara_attachment" value="${fixturePath('playwright', 'source', 'package.json')}"/>
<property name="probara_attachment" value="missing/trace.zip"/>
</properties></testcase></testsuite>`,
      { filePath: report, cwd },
    );

    expect(results[0]?.attachments).toEqual([
      {
        path: fixturePath('playwright', 'source', 'assets', 'server.log.txt'),
        contentType: 'text/plain',
      },
      {
        path: fixturePath('playwright', 'source', 'assets', 'pixel.png'),
        contentType: 'image/png',
      },
      {
        path: fixturePath('playwright', 'source', 'package.json'),
        contentType: 'application/json',
      },
      { path: fixturePath('playwright', 'missing', 'trace.zip'), contentType: 'application/zip' },
    ]);
    expect(warnings).toEqual([
      `${report}: attachment "missing/trace.zip" of "Cart > adds" was not found`,
    ]);
  });

  it('resolves a relative report path against the working directory', () => {
    const { results } = junitToResults(
      `<testsuite><testcase classname="Cart" name="adds"><system-out>[[ATTACHMENT|assets/pixel.png]]</system-out></testcase></testsuite>`,
      { filePath: 'source/report.xml', cwd: fixturePath('playwright') },
    );
    expect(results[0]?.attachments).toEqual([
      {
        path: fixturePath('playwright', 'source', 'assets', 'pixel.png'),
        contentType: 'image/png',
      },
    ]);
  });

  it('skips a testcase without a name, with a warning', () => {
    const { results, warnings } = junitToResults(
      `<testsuite><testcase classname="Cart"/><testcase classname="Cart" name="adds"/></testsuite>`,
      { filePath: 'report.xml' },
    );
    expect(keys(results)).toEqual(['Cart > adds']);
    expect(warnings).toEqual(['report.xml: skipped a testcase without a name (classname "Cart")']);
  });

  it('skips a testcase whose name holds no title segment, with a warning', () => {
    const { results, warnings } = junitToResults(
      `<testsuites><testsuite name="a.spec.ts" hostname="chromium">
<testcase classname="a.spec.ts" name=" › "/>
<testcase classname="a.spec.ts" name="[chromium]  ›  › "/>
<testcase classname="a.spec.ts" name="a › works"/>
</testsuite></testsuites>`,
      { filePath: 'report.xml', dialect: 'playwright' },
    );

    expect(keys(results)).toEqual(['a.spec.ts > a > works']);
    expect(warnings).toEqual([
      'report.xml: skipped a testcase without a title: its name " › " holds only separators (classname "a.spec.ts")',
      'report.xml: skipped a testcase without a title: its name "[chromium]  ›  › " holds only separators (classname "a.spec.ts")',
    ]);
  });

  it('keeps a testcase whose name is only a case id, titled by the id', () => {
    const { results, warnings } = junitToResults(
      `<testsuite name="a.spec.ts"><testcase classname="a.spec.ts" name="PRB-7 › "/></testsuite>`,
      { filePath: 'report.xml', dialect: 'playwright', projectCodes: ['PRB'] },
    );

    expect(warnings).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ caseDisplayId: 'PRB-7' });
    expect(keys(results)).toEqual(['a.spec.ts > PRB-7']);
  });

  it('reads a cypress-junit report, and only the shape cypress-junit writes', () => {
    const of = (xml: string, dialect?: 'cypress-junit' | 'generic') =>
      junitToResults(xml, { filePath: 'report.xml', projectCodes: ['PRB'], dialect });
    // What cypress-junit writes for one spec: the root suite names the spec, and every testcase's
    // classname is the test title, which its name ends with (or equals, outside any describe).
    const cypress = (attributes = { name: 'Mocha Tests', file: 'cypress/e2e/cart.cy.js' }) =>
      `<testsuites name="${attributes.name}" tests="2">
  <testsuite name="Root Suite" timestamp="2026-10-05T06:35:31" file="${attributes.file}"/>
  <testsuite name="Cart" timestamp="2026-10-05T06:35:31" tests="2">
    <testcase name="Cart adds an item" time="0.1" classname="adds an item"/>
    <testcase name="Cart checks out (PRB-12)" time="0.2" classname="checks out (PRB-12)"/>
  </testsuite>
</testsuites>`;

    const detected = of(cypress());
    expect(detected.dialect).toBe('cypress-junit');
    expect(keys(detected.results)).toEqual([
      'cypress/e2e/cart.cy.js > Cart adds an item',
      'cypress/e2e/cart.cy.js > Cart checks out',
    ]);
    expect(detected.results[1]).toMatchObject({
      caseDisplayId: 'PRB-12',
      startedAt: '2026-10-05T06:35:31Z',
      durationMs: 200,
    });
    // A spec named without the folder, by its extension alone.
    expect(of(cypress({ name: 'Mocha Tests', file: 'e2e/cart.cy.tsx' })).dialect).toBe(
      'cypress-junit',
    );

    // A mocha-junit report: no Cypress spec path, so it keeps another tool's reading.
    expect(of(cypress({ name: 'Mocha Tests', file: 'test/cart.test.js' })).dialect).toBe('generic');
    // A classname the name does not repeat is a writer that fills one of its own.
    expect(of(cypress().replace('classname="adds an item"', 'classname="cart"')).dialect).toBe(
      'generic',
    );
    // Two suites naming a file is not what cypress-junit writes (one root per spec).
    expect(
      of(cypress().replace('name="Cart"', 'name="Cart" file="cypress/e2e/other.cy.js"')).dialect,
    ).toBe('generic');
    // A single `<testsuite>` root is never cypress-junit: its root must be `<testsuites>`.
    expect(
      junitToResults(
        `<testsuite name="Root Suite" file="cypress/e2e/cart.cy.js"><testcase name="adds an item" classname="adds an item"/></testsuite>`,
        { filePath: 'report.xml' },
      ).dialect,
    ).toBe('generic');
    // A project that renames testsuitesTitle must say so: the CLI cannot guess it.
    expect(of(cypress({ name: 'Cypress', file: 'cypress/e2e/cart.cy.js' })).dialect).toBe(
      'generic',
    );
    expect(
      of(cypress({ name: 'Cypress', file: 'cypress/e2e/cart.cy.js' }), 'cypress-junit').dialect,
    ).toBe('cypress-junit');
    expect(
      keys(
        of(cypress({ name: 'Cypress', file: 'cypress/e2e/cart.cy.js' }), 'cypress-junit').results,
      ),
    ).toEqual(keys(detected.results));
  });

  it('reads a timestamp with an offset as it is, and a UTC one without as UTC', () => {
    const report = (timestamp: string) =>
      `<testsuites name="Mocha Tests"><testsuite name="Root Suite" file="cypress/e2e/cart.cy.js" timestamp="${timestamp}">
  <testcase name="adds an item" classname="adds an item"/>
</testsuite></testsuites>`;
    const startedAt = (timestamp: string) =>
      junitToResults(report(timestamp), { filePath: 'report.xml' }).results[0]?.startedAt;

    expect(startedAt('2026-10-05T06:35:31Z')).toBe('2026-10-05T06:35:31Z');
    expect(startedAt('2026-10-05T06:35:31')).toBe('2026-10-05T06:35:31Z');
    expect(startedAt('2026-10-05T01:35:31-05:00')).toBe('2026-10-05T01:35:31-05:00');
    expect(startedAt('2026-10-05T06:35:31.123')).toBe('2026-10-05T06:35:31.123Z');
  });

  it('says when a test ran by its own timestamp, else by that of its suite, else of the report', () => {
    const xml = `<testsuites timestamp="2026-10-05T01:00:00Z">
<testsuite name="a" timestamp="2026-10-05T02:00:00Z"><testcase name="own" timestamp="2026-10-05T03:00:00Z"/><testcase name="suite"/></testsuite>
<testsuite name="b"><testcase name="report"/></testsuite></testsuites>`;
    expect(
      junitToResults(xml, { filePath: 'report.xml' }).results.map(({ startedAt }) => startedAt),
    ).toEqual(['2026-10-05T03:00:00Z', '2026-10-05T02:00:00Z', '2026-10-05T01:00:00Z']);
  });

  it('returns no results for an empty report', () => {
    expect(junitToResults('<testsuites/>', { filePath: 'empty.xml' })).toEqual({
      dialect: 'generic',
      isSwift: false,
      sources: new Map(),
      results: [],
      finals: [],
      outsideFailures: [],
      outsideResults: new Set(),
      warnings: [],
      leftOut: 0,
    });
  });

  it('throws a JUnitParseError for a file that is not JUnit', () => {
    expect(() => junitToResults('<html/>', { filePath: 'page.xml' })).toThrow(JUnitParseError);
  });

  it('leaves the unhandled-errors suite of Vitest 5 out of the results, with one warning', () => {
    const { dialect, results, warnings, leftOut } = junitToResults(
      readFixture('vitest', 'junit-5.0.3.xml'),
      { filePath: 'reports/vitest.xml' },
    );

    expect(dialect).toBe('vitest');
    expect(results.map((result) => result.identity.file)).not.toContain('vitest unhandled errors');
    expect(leftOut).toBe(1);
    expect(warnings).toEqual([
      'reports/vitest.xml: left out 1 unhandled error (the "vitest unhandled errors" suite), which is not a test; --fail-on-failed-tests exits 3 for it',
    ]);
  });

  it('says in the plural when Vitest 5 left out several unhandled errors', () => {
    const { results, warnings, leftOut } = junitToResults(
      '<testsuites name="vitest tests">' +
        '<testsuite name="vitest unhandled errors" tests="2" failures="0" errors="2">' +
        '<testcase classname="vitest unhandled errors" name="Uncaught Exception: first">' +
        '<error message="first" type="Error">Error: first</error></testcase>' +
        '<testcase classname="vitest unhandled errors" name="Uncaught Exception: second">' +
        '<error message="second" type="Error">Error: second</error></testcase>' +
        '</testsuite></testsuites>',
      { filePath: 'reports/vitest.xml' },
    );

    expect(results).toEqual([]);
    expect(leftOut).toBe(2);
    expect(warnings).toEqual([
      'reports/vitest.xml: left out 2 unhandled errors (the "vitest unhandled errors" suite), which are not tests; --fail-on-failed-tests exits 3 for them',
    ]);
  });
});

describe('junitToResults with the statuses of an organization', () => {
  const read = (testcase: string, options = {}) =>
    junitToResults(`<testsuite name="s">${testcase}</testsuite>`, {
      filePath: 'report.xml',
      ...options,
    });

  it('names what the report says of a test that did not pass, for the status mapping', () => {
    const { results } = read(
      `<testcase name="fails"><failure message="no"/></testcase>
<testcase name="breaks"><error message="no"/></testcase>
<testcase name="is off" status="notrun"/>
<testcase name="is disabled" status="disabled"/>
<testcase name="is skipped"><skipped/></testcase>
<testcase name="passes" status="run"/>`,
    );
    expect(results.map(({ nativeStatus }) => nativeStatus)).toEqual([
      'failure',
      'error',
      'notrun',
      'disabled',
      undefined,
      undefined,
    ]);
  });

  it('takes the status of a probara_status property for how the test ended', () => {
    const property = (value: string) =>
      `<properties><property name="probara_status" value="${value}"/></properties>`;
    const { results, warnings } = read(
      `<testcase name="is known">${property('known_issue')}<failure message="no"/></testcase>
<testcase name="is flaky">${property('flaky')}<flakyFailure message="no"/></testcase>
<testcase name="is wrong">${property('Known issue')}</testcase>`,
    );
    expect(results.map(({ status, ownStatus }) => [status, ownStatus])).toEqual([
      ['failed', 'known_issue'],
      ['failed', undefined],
      ['passed', 'flaky'],
      ['passed', undefined],
    ]);
    expect(warnings).toEqual([
      'report.xml: ignored the probara_status property of "is wrong": it is not the slug of a result status, such as known_issue',
    ]);
  });
});
