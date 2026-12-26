/**
 * The JSON follows the schema `xcrun xcresulttool help get test-results tests` documents: no
 * bundle was recorded, since that takes a Mac.
 */
import { describe, expect, it } from 'vitest';
import { readXcresultTests, XcresultError } from './tests.js';
import { xcresultTool } from './tool.js';

interface TestNode {
  nodeType: string;
  name: string;
  result?: string;
  children?: TestNode[];
  [field: string]: unknown;
}

const failure = (name: string): TestNode => ({ nodeType: 'Failure Message', name });
const testCase = (
  name: string,
  result: string,
  children: TestNode[] = [],
  extra = {},
): TestNode => ({
  nodeType: 'Test Case',
  name,
  result,
  children,
  duration: '0,25s',
  ...extra,
});
const suite = (name: string, result: string, children: TestNode[]): TestNode => ({
  nodeType: 'Test Suite',
  name,
  result,
  children,
});

function read(result: string, suites: TestNode[]) {
  const testNodes = [
    {
      nodeType: 'Test Plan',
      name: 'Shop',
      result,
      children: [{ nodeType: 'Unit test bundle', name: 'ShopTests', result, children: suites }],
    },
  ];
  const text = JSON.stringify({ devices: [], testPlanConfigurations: [], testNodes });
  return readXcresultTests(text, { filePath: 'tests.json' });
}

describe('readXcresultTests', () => {
  it('names a test by its target, suite and function, as swift test does', () => {
    const { results, outsideFailures } = read('Failed', [
      suite('CartTests', 'Failed', [
        testCase('testPays()', 'Failed', [failure('CartTests.swift:12: broke')]),
        testCase('testAdds()', 'Passed'),
        testCase('testLater()', 'Skipped', [{ nodeType: 'Skip Message', name: 'not yet' }]),
        testCase('testKnown()', 'Expected Failure'),
      ]),
    ]);
    expect(results).toMatchObject([
      {
        identity: { titlePath: ['ShopTests.CartTests', 'testPays()'] },
        suitePath: ['ShopTests', 'CartTests'],
        status: 'failed',
        durationMs: 250,
        error: [{ message: 'CartTests.swift:12: broke' }],
      },
      { status: 'passed' },
      { status: 'skipped', notes: 'Skipped: not yet' },
      { status: 'passed' },
    ]);
    expect(outsideFailures).toEqual([]);
  });

  it("names Xcode's own result of a test, for the status mapping", () => {
    const { results } = read('Failed', [
      suite('CartTests', 'Failed', [
        testCase('testKnown()', 'Expected Failure'),
        testCase('testOdd()', 'unknown'),
        testCase('testPays()', 'Failed'),
      ]),
    ]);
    expect(results.map(({ status, nativeStatus }) => [status, nativeStatus])).toEqual([
      ['passed', 'expected_failure'],
      ['blocked', 'unknown'],
      ['failed', undefined],
    ]);
  });

  it('reports each repetition, and counts the last one', () => {
    const { results, finals } = read('Passed', [
      suite('CartTests', 'Passed', [
        testCase('testPays()', 'Passed', [
          {
            nodeType: 'Repetition',
            name: 'First Run',
            result: 'Failed',
            children: [failure('late')],
          },
          { nodeType: 'Repetition', name: 'Retry 1', result: 'Passed' },
        ]),
      ]),
    ]);
    expect(results.map(({ status, attempt }) => [status, attempt])).toEqual([
      ['failed', 1],
      ['passed', 2],
    ]);
    expect(finals.map(({ status }) => status)).toEqual(['passed']);
  });

  it('tells the devices of a test apart only when there are several', () => {
    const on = (name: string, result: string) => ({ nodeType: 'Device', name, result });
    const both = [on('iPhone 17', 'Passed'), on('iPad Air', 'Failed')];
    const { results } = read('Failed', [
      suite('CartTests', 'Failed', [
        testCase('testPays()', 'Failed', both),
        testCase('testAdds()', 'Passed', [on('iPhone 17', 'Passed')]),
      ]),
    ]);
    expect(results.map(({ identity, status }) => [identity.parameters, status])).toEqual([
      [{ device: 'iPhone 17' }, 'passed'],
      [{ device: 'iPad Air' }, 'failed'],
      [undefined, 'passed'],
    ]);
  });

  it('says what failed outside the tests', () => {
    const crashed = read('Failed', [
      suite('CartTests', 'Failed', [testCase('testPays()', 'Passed'), failure('setUp crashed')]),
    ]);
    expect(crashed.outsideFailures).toEqual([
      'tests.json: CartTests failed outside its tests: setUp crashed',
    ]);
    const system = read('Failed', [
      suite('System Failures', 'Failed', [testCase('ShopTests encountered an error', 'Failed')]),
    ]);
    expect(system.outsideFailures).toEqual(['tests.json: ShopTests encountered an error']);
    expect(system.outsideResults.size).toBe(1);
  });

  it('refuses another JSON', () => {
    expect(() => readXcresultTests('{}', { filePath: 'x.json' })).toThrow(XcresultError);
    expect(() => readXcresultTests('no', { filePath: 'x.json' })).toThrow(XcresultError);
  });
});

describe.skipIf(process.platform === 'darwin')('xcresultTool', () => {
  it('says how to convert a bundle anywhere but on macOS', async () => {
    await expect(xcresultTool('App.xcresult')).rejects.toThrow(
      /only read on macOS.*xcrun xcresulttool get test-results tests/,
    );
  });
});
