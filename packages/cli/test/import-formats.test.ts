/** `import bazel`, `import xcresult` and `validate junit` through the command line. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { configuredEnv, runCli, TOKEN } from './support/run-cli.js';

let fake: FakeProbara;
let dir: string;

beforeEach(async () => {
  fake = await startFakeProbara({ token: TOKEN });
  dir = mkdtempSync(join(tmpdir(), 'probara-cli-formats-'));
});
afterEach(async () => {
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

const sent = () => fake.reports().flatMap(({ results }) => results);

it('imports the tests of a Bazel build', async () => {
  writeFileSync(
    join(dir, 'test.xml'),
    '<testsuite><testcase classname="Cart" name="pays"/></testsuite>',
  );
  const events = [
    {
      id: { testResult: { label: '//shop:cart_test', run: 1, shard: 1, attempt: 1 } },
      testResult: {
        status: 'PASSED',
        testActionOutput: [{ name: 'test.xml', uri: pathToFileURL(join(dir, 'test.xml')).href }],
      },
    },
    { id: { buildFinished: {} }, finished: { exitCode: { name: 'SUCCESS', code: 0 } } },
  ];
  writeFileSync(join(dir, 'bep.json'), events.map((event) => JSON.stringify(event)).join('\n'));
  const run = await runCli(['import', 'bazel', 'bep.json', '--fail-on-failed-tests'], {
    cwd: dir,
    env: configuredEnv(fake.baseUrl),
  });
  expect(run.exitCode).toBe(0);
  expect(sent()).toMatchObject([{ automationKey: 'shop:cart_test > Cart > pays' }]);
  expect(fake.reports()[0]?.upload).toMatchObject({ framework: 'bazel' });

  writeFileSync(join(dir, 'other.json'), '{"tests":[]}');
  const refused = await runCli(['import', 'bazel', 'other.json'], {
    cwd: dir,
    env: configuredEnv(fake.baseUrl),
  });
  expect(refused.exitCode).toBe(2);
});

it('finds the owners of a Bazel target by its package', async () => {
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, 'CODEOWNERS'), '* @acme/all\n/shop/cart/ @acme/cart\n');
  writeFileSync(
    join(dir, 'test.xml'),
    '<testsuite><testcase classname="Cart" name="pays"/></testsuite>',
  );
  const uri = pathToFileURL(join(dir, 'test.xml')).href;
  const events = ['//shop/cart:cart_test', '//shop/cart', '//:root_test', '//shop/cart:no_xml'].map(
    (label) => ({
      id: { testResult: { label, run: 1, shard: 1, attempt: 1 } },
      testResult: {
        status: 'PASSED',
        testActionOutput: label.endsWith('no_xml') ? [] : [{ name: 'test.xml', uri }],
      },
    }),
  );
  const finished = {
    id: { buildFinished: {} },
    finished: { exitCode: { name: 'SUCCESS', code: 0 } },
  };
  writeFileSync(
    join(dir, 'bep.json'),
    [...events, finished].map((event) => JSON.stringify(event)).join('\n'),
  );
  await runCli(['import', 'bazel', 'bep.json'], { cwd: dir, env: configuredEnv(fake.baseUrl) });
  expect(sent().map(({ automationKey, owners }) => [automationKey, owners])).toEqual([
    ['shop/cart:cart_test > Cart > pays', ['@acme/cart']],
    ['shop/cart > Cart > pays', ['@acme/cart']],
    [':root_test > Cart > pays', ['@acme/all']],
    ['shop/cart:no_xml > //shop/cart:no_xml', ['@acme/cart']],
  ]);
});

describe('the file of a Swift test', () => {
  const swift = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const xunit = (cases: string) =>
    `<testsuites><testsuite name="TestResults">${cases}</testsuite></testsuites>`;
  const files = () => sent().map(({ automationKey, file }) => [automationKey, file]);

  beforeEach(() => {
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'CODEOWNERS'), '/Tests/ShopTests/ @acme/shop\n');
    swift(
      'Tests/ShopTests/CartTests.swift',
      'final class CartTests: XCTestCase {\n  func testPays() {}\n}',
    );
    swift('Tests/ShopTests/Cart+More.swift', 'extension CartTests {\n  func testAdds() {}\n}');
    swift(
      'Tests/ShopTests/Loose.swift',
      '// func gone() {}\n@Test func ships() {}\n@Test("in two steps") func two() {}',
    );
    swift('Tests/ApiTests/CartTests.swift', 'struct CartTests { @Test func testPays() {} }');
    swift('.build/checkouts/Dep/Gone.swift', '@Test func gone() {}');
    swift('build/Gone.swift', '@Test func gone() {}');
  });

  it('is the one of the checkout that declares it', async () => {
    writeFileSync(
      join(dir, 'swift.xml'),
      xunit(
        [
          ['ShopTests.CartTests', 'testPays'],
          ['ShopTests.CartTests', 'testAdds'],
          ['ShopTests.CartTests', 'testInherited'],
          ['ShopTests', 'ships()'],
          ['ShopTests', 'in two steps'],
          ['ShopTests', 'gone()'],
        ]
          .map(([suite, name]) => `<testcase classname="${suite}" name="${name}"/>`)
          .join(''),
      ),
    );
    const run = await runCli(['import', 'junit', 'swift.xml'], {
      cwd: dir,
      env: configuredEnv(fake.baseUrl),
    });
    expect(files()).toEqual([
      ['ShopTests.CartTests > testPays', 'Tests/ShopTests/CartTests.swift'],
      ['ShopTests.CartTests > testAdds', 'Tests/ShopTests/Cart+More.swift'],
      ['ShopTests.CartTests > testInherited', 'Tests/ShopTests/CartTests.swift'],
      ['ShopTests > ships()', 'Tests/ShopTests/Loose.swift'],
      ['ShopTests > in two steps', 'Tests/ShopTests/Loose.swift'],
      ['ShopTests > gone()', undefined],
    ]);
    expect(sent()[0]?.owners).toEqual(['@acme/shop']);
    expect(run.stderr).toContain('1 of 6 Swift results are sent without a file');
  });

  it('is looked up for a result bundle too, and left alone in a report of another tool', async () => {
    const testCase = { nodeType: 'Test Case', name: 'testPays()', result: 'Passed' };
    const testSuite = { nodeType: 'Test Suite', name: 'CartTests', children: [testCase] };
    writeFileSync(
      join(dir, 'tests.json'),
      JSON.stringify({
        testNodes: [{ nodeType: 'Unit test bundle', name: 'ApiTests', children: [testSuite] }],
      }),
    );
    await runCli(['import', 'xcresult', 'tests.json'], {
      cwd: dir,
      env: configuredEnv(fake.baseUrl),
    });
    writeFileSync(
      join(dir, 'other.xml'),
      '<testsuite name="unit"><testcase classname="ShopTests" name="ships()"/></testsuite>',
    );
    await runCli(['import', 'junit', 'other.xml'], { cwd: dir, env: configuredEnv(fake.baseUrl) });
    expect(files()).toEqual([
      ['ApiTests.CartTests > testPays()', 'Tests/ApiTests/CartTests.swift'],
      ['ShopTests > ships()', undefined],
    ]);
  });
});

it('imports a result bundle through xcresulttool, and the JSON it wrote', async () => {
  const json = JSON.stringify({
    testNodes: [
      {
        nodeType: 'Unit test bundle',
        name: 'ShopTests',
        result: 'Failed',
        children: [{ nodeType: 'Test Case', name: 'pays()', result: 'Failed' }],
      },
    ],
  });
  mkdirSync(join(dir, 'build', 'App.xcresult'), { recursive: true });
  writeFileSync(join(dir, 'tests.json'), json);
  const bundles: string[] = [];
  for (const path of ['build', 'build/*.xcresult', 'build/App.xcresult', 'tests.json']) {
    const run = await runCli(['import', 'xcresult', path, '--fail-on-failed-tests'], {
      cwd: dir,
      env: configuredEnv(fake.baseUrl),
      xcresult: (bundle) => {
        bundles.push(bundle);
        return Promise.resolve(json);
      },
    });
    expect(run.exitCode).toBe(3);
  }
  expect(bundles).toEqual(Array.from({ length: 3 }, () => join(dir, 'build', 'App.xcresult')));
  expect(sent().map(({ automationKey }) => automationKey)).toEqual(
    Array.from({ length: 4 }, () => 'ShopTests > pays()'),
  );
});

describe('probara validate junit', () => {
  const validate = (args: string[]) =>
    runCli(['validate', 'junit', ...args], { cwd: dir, env: {} });

  it('warns about what makes the results worse, and exits 0', async () => {
    writeFileSync(
      join(dir, 'a.xml'),
      `<testsuite name="s" tests="5"><testcase classname="Cart" name="pays" time="1"/>
<testcase classname="Cart" name="pays"/><testcase classname="Cart" name=""/><testcase name="adds"/></testsuite>`,
    );
    const run = await validate(['a.xml']);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain('a.xml: valid (generic, 4 tests)');
    for (const warning of [
      '1 testcase without a name',
      'several testcases have the same name, so their results mix in one case: "Cart > pays"',
      '3 testcases in a suite without a timestamp',
      '2 testcases without a time',
      '3 testcases without a file',
    ]) {
      expect(run.stdout).toContain(warning);
    }
    expect(fake.requests).toHaveLength(0);
  });

  it('has nothing to say of a good report', async () => {
    writeFileSync(
      join(dir, 'a.xml'),
      '<testsuite name="s" tests="1" timestamp="2026-07-01T10:00:00Z"><testcase classname="Cart" name="pays" time="1" file="cart.rb"/></testsuite>',
    );
    expect((await validate(['a.xml'])).stdout).toBe('a.xml: valid (generic, 1 test)\n');
  });

  it('exits 2 for a file that cannot be imported', async () => {
    writeFileSync(join(dir, 'a.xml'), '<testsuite/>');
    writeFileSync(join(dir, 'b.xml'), '<testsuite>');
    const run = await validate(['.', '--json']);
    expect(run.exitCode).toBe(2);
    expect(JSON.parse(run.stdout)).toMatchObject({
      exitCode: 2,
      files: [
        { path: 'a.xml', valid: true, warnings: ['it holds no test'] },
        { path: 'b.xml', valid: false },
      ],
    });
    expect((await validate(['none.xml'])).exitCode).toBe(2);
    expect((await validate([])).exitCode).toBe(2);
  });
});
