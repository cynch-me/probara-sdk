/**
 * Writers without a recorded fixture: the shapes their documentation and source describe, each with
 * a pass, a failure, a skip and, where the writer has one, a retry.
 */
import { toReportEntry } from '@probara/core';
import { describe, expect, it } from 'vitest';
import { junitToResults } from './to-results.js';

function convert(xml: string) {
  const conversion = junitToResults(xml, { filePath: 'report.xml' });
  return {
    ...conversion,
    entries: conversion.results.map((result) => {
      const { automationKey, status, attempt, file, error } = toReportEntry(result, {
        rootDir: '/repo',
        repositoryRoot: '/repo',
      }).entry;
      return {
        key: automationKey,
        status,
        ...(attempt === undefined ? {} : { attempt }),
        ...(file === undefined ? {} : { file }),
        ...(error === undefined ? {} : { type: error.type, message: error.message }),
      };
    }),
  };
}

describe('JUnit written by other tools', () => {
  it('reads go-junit-report, and tells a package that did not build from a test', () => {
    const { dialect, entries, outsideFailures } =
      convert(`<testsuites tests="4" failures="2" skipped="1">
  <testsuite name="example.com/shop/cart" tests="3" failures="1" errors="0" id="0" hostname="ci" skipped="1" time="0.300" timestamp="2026-11-02T10:00:00Z">
    <properties><property name="go.version" value="go1.25.3 linux/amd64"></property></properties>
    <testcase name="TestAdd" classname="example.com/shop/cart" time="0.100"></testcase>
    <testcase name="TestPay" classname="example.com/shop/cart" time="0.200"><failure message="Failed"><![CDATA[    cart_test.go:14: want 3, got 2]]></failure></testcase>
    <testcase name="TestShip" classname="example.com/shop/cart" time="0.000"><skipped message="Skipped"><![CDATA[    cart_test.go:20: no carrier]]></skipped></testcase>
  </testsuite>
  <testsuite name="example.com/shop/api" tests="1" failures="1" errors="0" id="1" time="0.000">
    <testcase name="[build failed]" classname="example.com/shop/api" time="0.000"><failure message="Failed"><![CDATA[api.go:3: undefined: x]]></failure></testcase>
  </testsuite>
</testsuites>`);
    expect(dialect).toBe('gotestsum');
    expect(entries).toMatchObject([
      { key: 'example.com/shop/cart > TestAdd', status: 'passed' },
      { key: 'example.com/shop/cart > TestPay', status: 'failed' },
      { key: 'example.com/shop/cart > TestShip', status: 'skipped' },
      { status: 'failed' },
    ]);
    expect(outsideFailures).toEqual([
      'report.xml: example.com/shop/api failed outside its tests ([build failed])',
    ]);
  });

  it('numbers the runs of gotestsum --rerun-fails, whose last one counts', () => {
    const { entries, finals } =
      convert(`<testsuites><testsuite name="example.com/shop" tests="3" failures="1" errors="0" time="0.1">
<properties><property name="go.version" value="go1.25.3"/></properties>
<testcase classname="example.com/shop" name="TestPay" time="0.1"><failure message="Failed" type="">want 3</failure></testcase>
<testcase classname="example.com/shop" name="TestAdd" time="0.1"/>
<testcase classname="example.com/shop" name="TestPay" time="0.1"/>
</testsuite></testsuites>`);
    expect(entries).toMatchObject([
      { key: 'example.com/shop > TestPay', status: 'failed', attempt: 1 },
      { key: 'example.com/shop > TestAdd', status: 'passed' },
      { key: 'example.com/shop > TestPay', status: 'passed', attempt: 2 },
    ]);
    expect(finals.map(({ status }) => status)).toEqual(['passed', 'passed']);
  });

  it('reads RSpec (rspec_junit_formatter)', () => {
    const { dialect, entries, outsideFailures } = convert(`<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="rspec" tests="3" skipped="1" failures="1" errors="0" time="0.02" timestamp="2026-11-02T10:00:00+00:00" hostname="ci">
<properties><property name="seed" value="4711"/></properties>
<testcase classname="spec.models.cart_spec" name="Cart adds an item" file="./spec/models/cart_spec.rb" time="0.001"></testcase>
<testcase classname="spec.models.cart_spec" name="Cart pays" file="./spec/models/cart_spec.rb" time="0.002"><failure message="expected: 3 got: 2" type="RSpec::Expectations::ExpectationNotMetError">Failure/Error: expect(total).to eq(3)</failure></testcase>
<testcase classname="spec.models.cart_spec" name="Cart ships" file="./spec/models/cart_spec.rb" time="0.0"><skipped/></testcase>
</testsuite>`);
    expect(dialect).toBe('generic');
    expect(entries).toMatchObject([
      { key: 'spec.models.cart_spec > Cart adds an item', file: 'spec/models/cart_spec.rb' },
      { status: 'failed', type: 'RSpec::Expectations::ExpectationNotMetError' },
      { key: 'spec.models.cart_spec > Cart ships', status: 'skipped' },
    ]);
    expect(outsideFailures).toEqual([]);
  });

  it('reads Gradle, and a class whose set-up failed is no test', () => {
    const { entries, outsideFailures } = convert(`<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="shop.CartTest" tests="4" skipped="1" failures="2" errors="0" timestamp="2026-11-02T10:00:00.000Z" hostname="ci" time="0.1">
<properties/>
<testcase name="adds()" classname="shop.CartTest" time="0.01"/>
<testcase name="pays()" classname="shop.CartTest" time="0.02"><failure message="expected: &lt;3&gt; but was: &lt;2&gt;" type="org.opentest4j.AssertionFailedError">at shop.CartTest.pays(CartTest.java:12)</failure></testcase>
<testcase name="ships()" classname="shop.CartTest" time="0.0"><skipped/></testcase>
<testcase name="initializationError" classname="shop.CartTest" time="0.0"><failure message="no database" type="java.lang.IllegalStateException">at shop.CartTest.init</failure></testcase>
<system-out><![CDATA[]]></system-out><system-err><![CDATA[]]></system-err>
</testsuite>`);
    expect(entries.slice(0, 3)).toMatchObject([
      { key: 'shop.CartTest > adds()', status: 'passed' },
      { status: 'failed', type: 'org.opentest4j.AssertionFailedError' },
      { status: 'skipped' },
    ]);
    expect(outsideFailures).toEqual([
      'report.xml: shop.CartTest failed outside its tests (initializationError)',
    ]);
  });

  it('reads the retries of Gradle (mergeReruns), and a Surefire class that failed before its tests', () => {
    const { entries, finals } =
      convert(`<testsuite name="shop.CartTest" tests="1" skipped="0" failures="0" errors="0">
<testcase name="pays()" classname="shop.CartTest" time="0.02"><flakyFailure message="timeout" type="java.util.concurrent.TimeoutException"><stackTrace>at pays</stackTrace></flakyFailure></testcase>
</testsuite>`);
    expect(entries).toMatchObject([
      { status: 'failed', attempt: 1, type: 'java.util.concurrent.TimeoutException' },
      { status: 'passed', attempt: 2 },
    ]);
    expect(finals).toHaveLength(1);

    const beforeAll =
      convert(`<testsuite xsi:noNamespaceSchemaLocation="https://maven.apache.org/surefire/maven-surefire-plugin/xsd/surefire-test-report.xsd" name="shop.CartTest" tests="1" errors="1" skipped="0" failures="0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<testcase name="" classname="shop.CartTest" time="0"><error message="no database" type="java.lang.IllegalStateException">at init</error></testcase>
</testsuite>`);
    expect(beforeAll.outsideFailures).toEqual([
      'report.xml: shop.CartTest failed outside its tests',
    ]);
  });

  it('reads NUnit through the JUnit logger of dotnet test', () => {
    const { entries } = convert(`<testsuites>
<testsuite name="Shop.Tests.dll" tests="3" skipped="1" failures="1" errors="0" time="0.1" timestamp="2026-11-02T10:00:00" hostname="ci" id="0" package="Shop.Tests.dll">
<properties/>
<testcase classname="Shop.Tests.CartTests" name="Adds(1,2)" time="0.01"/>
<testcase classname="Shop.Tests.CartTests" name="Pays" time="0.01"><failure type="failure" message="Expected: 3 But was: 2">at Shop.Tests.CartTests.Pays()</failure></testcase>
<testcase classname="Shop.Tests.CartTests" name="Ships" time="0"><skipped message="no carrier"/></testcase>
</testsuite></testsuites>`);
    expect(entries).toMatchObject([
      { key: 'Shop.Tests.CartTests > Adds(1,2)', status: 'passed' },
      { key: 'Shop.Tests.CartTests > Pays', status: 'failed', message: 'Expected: 3 But was: 2' },
      { status: 'skipped' },
    ]);
  });

  it('reads PHPUnit, whose suites nest and count what is inside them', () => {
    const { entries, outsideFailures } = convert(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="/repo/phpunit.xml" tests="3" assertions="2" errors="1" failures="1" skipped="0" time="0.01">
    <testsuite name="unit" tests="3" assertions="2" errors="1" failures="1" skipped="0" time="0.01">
      <testsuite name="Tests\\CartTest" file="/repo/tests/CartTest.php" tests="3" assertions="2" errors="1" failures="1" skipped="0" time="0.01">
        <testcase name="testAdds" file="/repo/tests/CartTest.php" line="9" class="Tests\\CartTest" classname="Tests.CartTest" assertions="1" time="0.001"/>
        <testcase name="testPays" file="/repo/tests/CartTest.php" line="14" class="Tests\\CartTest" classname="Tests.CartTest" assertions="1" time="0.001"><failure type="PHPUnit\\Framework\\ExpectationFailedException">Failed asserting that 2 is identical to 3.</failure></testcase>
        <testcase name="testShips" file="/repo/tests/CartTest.php" line="19" class="Tests\\CartTest" classname="Tests.CartTest" assertions="0" time="0.001"><error type="RuntimeException">no carrier</error></testcase>
      </testsuite>
    </testsuite>
  </testsuite>
</testsuites>`);
    expect(entries).toMatchObject([
      { key: 'Tests.CartTest > testAdds', status: 'passed', file: 'tests/CartTest.php' },
      { status: 'failed', file: 'tests/CartTest.php' },
      { status: 'failed', type: 'RuntimeException' },
    ]);
    expect(outsideFailures).toEqual([]);
  });

  it('reads swift test --xunit-output of Swift Testing', () => {
    const { dialect, entries } = convert(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="TestResults" errors="0" tests="3" failures="1" skipped="1" time="0.0012">
    <testcase classname="ShopTests.CartSuite" name="adds()" time="0.0006" />
    <testcase classname="ShopTests.CartSuite" name="pays(amount:)" time="0.0006"><failure message="Expectation failed: (total → 2) == 3" /></testcase>
    <testcase classname="ShopTests" name="ships()" time="0"><skipped>no carrier</skipped></testcase>
  </testsuite>
</testsuites>`);
    expect(dialect).toBe('generic');
    expect(entries).toMatchObject([
      { key: 'ShopTests.CartSuite > adds()', status: 'passed' },
      { key: 'ShopTests.CartSuite > pays(amount:)', status: 'failed' },
      { key: 'ShopTests > ships()', status: 'skipped' },
    ]);
  });

  it('finds the failures a report counts and no testcase has, and a report cut short', () => {
    expect(
      convert(
        '<testsuites><testsuite name="unit" tests="1" failures="0" errors="1"><testcase name="adds"/></testsuite></testsuites>',
      ).outsideFailures,
    ).toEqual([
      'report.xml: the suite "unit" counts 1 failure and holds 0: something failed outside a test',
    ]);
    expect(
      convert(
        '<testsuites tests="4"><testsuite name="unit"><testcase name="adds"/></testsuite></testsuites>',
      ).outsideFailures,
    ).toEqual(['report.xml: the report counts 4 tests and holds 1: the report is not complete']);
  });

  it('tells a mocha hook from a test', () => {
    const { outsideFailures, outsideResults, finals } = convert(
      '<testsuites><testsuite name="Cart"><testcase name="Cart &quot;before each&quot; hook for &quot;adds&quot;" classname="&quot;before each&quot; hook for &quot;adds&quot;"><failure message="no database"/></testcase></testsuite></testsuites>',
    );
    expect(outsideFailures).toEqual(['report.xml: Cart "before each" hook for "adds" failed']);
    expect(outsideResults).toEqual(new Set(finals));
  });
});
