/**
 * The exit code of the real `jest` with quarantined tests and repeated new tests, against a fake
 * Probara: 0 only when nothing but them failed, and Probara recorded it.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createWorkspace,
  JEST_VERSIONS,
  probaraEnv,
  TOKEN,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const TIMEOUT = 120_000;

const PASSES = "test('passes', () => {});\n";
const FLAKY = "test('is quarantined', () => { expect(1).toBe(2); });\n";
const BROKEN = "test('is broken', () => { expect(1).toBe(2); });\n";

const QUARANTINED = {
  caseDisplayId: 'SHOP-7',
  automationKey: 'cart.test.js > is quarantined',
  title: 'is quarantined',
  parameters: null,
  status: 'flaky' as const,
  source: 'automatic' as const,
};

const REPEATS = {
  enabled: true,
  failOnFlaky: false,
  steps: [
    { underMs: 300, repeats: 3 },
    { underMs: 60_000, repeats: 1 },
  ],
  faultyMinTests: 5,
  faultyPercent: 30,
};

describe.each(JEST_VERSIONS)('quarantine and repeats in $name', (jest) => {
  let fake: FakeProbara;
  let workspace: Workspace;
  let count = 0;

  /** Runs `files` as a project of their own. */
  async function run(
    files: Record<string, string>,
    options: { config?: object; env?: Record<string, string>; args?: string[] } = {},
  ): Promise<CommandRun> {
    const dir = join(workspace.dir, `run-${String((count += 1))}`);
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content);
    }
    const config = {
      rootDir: dir,
      reporters: ['default', ['@probara/jest-reporter', { rootDir: dir }]],
      setupFilesAfterEnv: ['@probara/jest-reporter/setup'],
      ...options.config,
    };
    await writeFile(join(dir, 'jest.config.json'), JSON.stringify(config));
    return workspace.jest(['-c', join(dir, 'jest.config.json'), ...(options.args ?? [])], {
      ...probaraEnv(fake.baseUrl),
      ...options.env,
    });
  }

  const entries = () =>
    fake
      .reports()
      .flatMap((report) => report.results)
      .map(
        ({ automationKey, attempt, repeat, status }) =>
          `${String(automationKey)} | ${String(attempt)} | ${repeat ?? '-'} | ${status}`,
      );

  beforeAll(async () => {
    workspace = await createWorkspace(jest);
  }, TIMEOUT);

  beforeEach(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    fake.setStability('SHOP', { quarantineEnabled: true, quarantined: [QUARANTINED] });
    return () => fake.close();
  });

  afterAll(() => workspace.remove());

  it(
    'exits 0 when only a quarantined test failed, which Jest shows as failed',
    async () => {
      const result = await run({ 'cart.test.js': 'jest.retryTimes(1);\n' + PASSES + FLAKY });

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toMatch(/Test Suites: 1 failed/);
      expect(result.stderr).toContain('Exit code 0 instead of 1: only quarantined tests failed');
      const reports = fake.reports();
      expect(
        reports
          .flatMap((report) => report.results)
          .filter((entry) => entry.status === 'failed')
          .map(({ attempt, quarantined }) => ({ attempt, quarantined })),
      ).toEqual([
        { attempt: 1, quarantined: true },
        { attempt: 2, quarantined: true },
      ]);
      expect(reports.at(-1)?.upload).toMatchObject({
        framework: 'jest',
        finished: true,
        originalExitCode: 1,
        exitCode: 0,
      });
    },
    TIMEOUT,
  );

  it(
    'exits 0 when the quarantined test failed for a snapshot',
    async () => {
      const result = await run(
        {
          'cart.test.js':
            "test('is quarantined', () => { expect('new').toMatchSnapshot(); });\n" + PASSES,
          '__snapshots__/cart.test.js.snap':
            `// Jest Snapshot v1, ${jest.name === 'Jest 29' ? 'https://goo.gl/fbAQLP' : 'https://jestjs.io/docs/snapshot-testing'}` +
            '\n\nexports[`is quarantined 1`] = `"old"`;\n',
        },
        { args: ['--ci'] },
      );
      expect(result.stderr).toContain('1 snapshot failed');
      expect(result.exitCode).toBe(0);
    },
    TIMEOUT,
  );

  it.each<[string, string, Record<string, string>, object?]>([
    ['another test failed', 'is broken', { 'cart.test.js': FLAKY + BROKEN }],
    ['a test that is not quarantined failed', 'is broken', { 'cart.test.js': BROKEN }],
    [
      'a file did not load',
      'no module',
      { 'cart.test.js': FLAKY, 'bad.test.js': "throw new Error('no module');\n" },
    ],
    [
      'an afterAll hook failed',
      'cart.test.js failed outside its tests',
      { 'cart.test.js': "afterAll(() => { throw new Error('hook'); });\n" + FLAKY },
    ],
    [
      'the coverage threshold is not met',
      'Jest exits 1 all the same',
      {
        'cart.test.js': "require('./cart.js');\n" + FLAKY,
        'cart.js': 'exports.add = (a, b) => a + b;\nexports.remove = () => 0;\n',
      },
      { collectCoverage: true, coverageThreshold: { global: { functions: 100 } } },
    ],
    [
      'bail stopped the run',
      'bail stopped the run after 1 failure',
      { 'cart.test.js': FLAKY, 'other.test.js': PASSES },
      { bail: 1 },
    ],
    [
      'the probara.ignore() of a failure hides it from Probara',
      'is not reported to Probara: cart.test.js › is ignored',
      {
        'cart.test.js':
          "const { probara } = require('@probara/jest-reporter');\n" +
          FLAKY +
          "test('is ignored', () => { probara.ignore(); expect(1).toBe(2); });\n",
      },
    ],
  ])(
    'keeps the exit code when %s',
    async (_name, says, files, config = {}) => {
      const result = await run(files, { config });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(says);
    },
    TIMEOUT,
  );

  it(
    'keeps the exit code when Probara cannot be reached, or quarantine is off',
    async () => {
      const files = { 'cart.test.js': FLAKY };
      const offline = await run(files, {
        env: { PROBARA_BASE_URL: 'http://127.0.0.1:9', PROBARA_MAX_RETRIES: '0' },
      });
      expect(offline.exitCode).toBe(1);
      expect((await run(files, { env: { PROBARA_QUARANTINE: '0' } })).exitCode).toBe(1);
      const dry = await run(files, { env: { PROBARA_QUARANTINE: 'dry-run' } });
      expect(dry.exitCode).toBe(1);
      expect(dry.stderr).toMatch(/dry run/i);
    },
    TIMEOUT,
  );

  it(
    'repeats a new test by the duration of its first attempt, and passes when one attempt passed',
    async () => {
      fake.setStability('SHOP', {
        repeatNewTests: { ...REPEATS, faultyMinTests: 10 },
        knownTests: [
          { caseDisplayId: 'SHOP-1', automationKey: 'cart.test.js > passes' },
          { caseDisplayId: 'SHOP-3', automationKey: null },
          { caseDisplayId: 'SHOP-9', automationKey: null },
        ],
      });
      const result = await run({
        'cart.test.js':
          "const { probara } = require('@probara/jest-reporter');\n" +
          'let runs = 0;\nlet hooks = 0;\nbeforeEach(() => { hooks += 1; });\n' +
          PASSES +
          "describe('new', () => {\n" +
          "  test('is fast', () => { runs += 1; probara.comment(`run ${runs}`); if (runs === 2) throw new Error('flaky'); });\n" +
          "  test('is slow', () => new Promise((resolve) => setTimeout(resolve, 400)));\n" +
          "  test('is linked', () => { probara.id('SHOP-9'); });\n" +
          "  test('is linked to a new case', () => { probara.id('SHOP-10'); });\n" +
          "  test('SHOP-11 is titled by a new case', () => {});\n" +
          "  test('opts out', () => { probara.noRepeat(); });\n" +
          "  test('has a snapshot', () => { expect(1).toMatchInlineSnapshot('1'); });\n" +
          "  test.skip('is skipped', () => {});\n" +
          '});\n' +
          "test('SHOP-3 ran every hook', () => { expect(hooks).toBe(19); });\n",
      });

      const key = (title: string) => `cart.test.js > new ${title}`;
      expect(entries()).toEqual([
        'cart.test.js > passes | 1 | - | passed',
        `${key('is fast')} | 1 | new_test | passed`,
        `${key('is fast')} | 2 | new_test | failed`,
        `${key('is fast')} | 3 | new_test | passed`,
        `${key('is fast')} | 4 | new_test | passed`,
        `${key('is slow')} | 1 | new_test | passed`,
        `${key('is slow')} | 2 | new_test | passed`,
        `${key('is linked')} | 1 | - | passed`,
        ...[1, 2, 3, 4].map((n) => `${key('is linked to a new case')} | ${n} | new_test | passed`),
        ...[1, 2, 3, 4].map((n) => `${key('is titled by a new case')} | ${n} | new_test | passed`),
        `${key('opts out')} | 1 | - | passed`,
        `${key('has a snapshot')} | 1 | - | passed`,
        'cart.test.js > ran every hook | 1 | - | passed',
        `${key('is skipped')} | 1 | - | skipped`,
      ]);
      expect(result.stderr).toContain('every new test passed when repeated');
      expect(result.exitCode).toBe(0);
      expect(
        fake
          .reports()
          .flatMap((report) => report.results)
          .flatMap((entry) => (entry.repeat === undefined ? [] : [entry.notes ?? ''])),
      ).toEqual(expect.arrayContaining([expect.stringContaining('run 3')]));
    },
    TIMEOUT,
  );

  it(
    'fails for a flaky new test when the project asks for it, and repeats none when too many look new',
    async () => {
      const files = {
        'cart.test.js':
          "let runs = 0;\ntest('is new', () => { runs += 1; if (runs === 2) throw new Error('flaky'); });\n",
      };
      const knownTests = [{ caseDisplayId: 'SHOP-1', automationKey: 'cart.test.js > passes' }];
      fake.setStability('SHOP', {
        repeatNewTests: { ...REPEATS, failOnFlaky: true },
        knownTests,
      });
      expect((await run(files)).exitCode).toBe(1);

      fake.setStability('SHOP', {
        repeatNewTests: { ...REPEATS, faultyMinTests: 0 },
        knownTests,
      });
      expect((await run(files)).exitCode).toBe(0);
    },
    TIMEOUT,
  );

  it.each([
    ['names', { displayName: 'a' }, { displayName: 'b' }],
    ['no names', {}, {}],
  ])(
    'exits 1 when a new test always fails in one project and passes in the other, with %s',
    async (_name, first, second) => {
      fake.setStability('SHOP', {
        repeatNewTests: REPEATS,
        knownTests: [{ caseDisplayId: 'SHOP-1', automationKey: 'cart.test.js > passes' }],
      });
      const projects = [first, second].map((project, index) => ({
        ...project,
        rootDir: '<rootDir>',
        globals: { BROKEN: index === 1 },
        setupFilesAfterEnv: ['@probara/jest-reporter/setup'],
      }));
      const result = await run(
        {
          'cart.test.js':
            PASSES + "test('is new', () => { if (BROKEN) throw new Error('no'); });\n",
        },
        { config: { projects } },
      );
      expect(result.stderr).toContain('Test Suites:');
      expect(entries().filter((entry) => entry.endsWith('| new_test | passed'))).toHaveLength(4);
      expect(entries().filter((entry) => entry.endsWith('| new_test | failed'))).toHaveLength(4);
      expect(result.exitCode, result.stderr).toBe(1);
      expect(result.stderr).not.toContain('failed and then passed');
    },
    TIMEOUT,
  );

  describe('a new test passes only with an attempt known to have passed', () => {
    const only = async (body: string) => {
      fake.setStability('SHOP', {
        repeatNewTests: REPEATS,
        knownTests: [{ caseDisplayId: 'SHOP-1', automationKey: 'cart.test.js > passes' }],
      });
      return run({ 'cart.test.js': 'let runs = 0;\n' + PASSES + body }, {});
    };

    it.each<[string, string, number]>([
      ['its body always throws', "test('is new', () => { throw new Error('no'); });\n", 4],
      [
        'a beforeEach always throws',
        "describe('d', () => { beforeEach(() => { throw new Error('no'); }); test('is new', () => {}); });\n",
        4,
      ],
      [
        'an afterEach always throws',
        "describe('d', () => { afterEach(() => { throw new Error('no'); }); test('is new', () => {}); });\n",
        4,
      ],
      ['it always times out', "test('is new', () => new Promise(() => {}), 400);\n", 2],
    ])(
      'exits 1 when %s, with and without retries',
      async (_name, body, attempts) => {
        const result = await only(body);
        expect(result.exitCode, result.stderr).toBe(1);
        expect(result.stderr).not.toContain('failed and then passed');
        expect(entries().filter((entry) => entry.includes('| new_test |'))).toHaveLength(attempts);
        expect(entries().filter((entry) => entry.endsWith('| new_test | passed'))).toEqual([]);

        const retried = await only('jest.retryTimes(1);\n' + body);
        expect(retried.exitCode, retried.stderr).toBe(1);
        expect(retried.stderr).not.toContain('failed and then passed');
      },
      TIMEOUT,
    );

    it.each([
      ['the last attempt', 'runs === 4'],
      ['every attempt but the last', 'runs !== 4'],
    ])(
      'exits 0 when it failed in %s only',
      async (_name, fails) => {
        const result = await only(
          `test('is new', () => { runs += 1; if (${fails}) throw new Error('no'); });\n`,
        );
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toContain('1 new test failed and then passed when repeated');
      },
      TIMEOUT,
    );
  });
});
