/**
 * The exit code of the real `vitest` with quarantined tests and repeated new tests, against a fake
 * Probara: 0 only when nothing but them failed, and Probara recorded it.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildReporter } from './support/reporter-build.js';
import {
  createWorkspace,
  probaraEnv,
  TOKEN,
  VITEST_VERSIONS,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const TIMEOUT = 120_000;

const IMPORTS =
  "import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';\n";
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

describe.each(VITEST_VERSIONS)('quarantine and repeats in $name', (vitest) => {
  let fake: FakeProbara;
  let workspace: Workspace;
  let count = 0;

  /** Runs `files` as a project of their own. */
  async function run(
    files: Record<string, string>,
    options: { config?: string; env?: Record<string, string> } = {},
  ): Promise<CommandRun> {
    const dir = `run-${String((count += 1))}`;
    await mkdir(join(workspace.dir, dir));
    for (const [name, content] of Object.entries(files)) {
      await writeFile(
        join(workspace.dir, dir, name),
        name.endsWith('.test.js') ? IMPORTS + content : content,
      );
    }
    await writeFile(
      join(workspace.dir, dir, 'vitest.config.mjs'),
      `export default { test: { reporters: ['default', '@probara/vitest-reporter'], ${options.config ?? ''} } };\n`,
    );
    return workspace.vitest(['run', '--root', dir], {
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
    await buildReporter();
    workspace = await createWorkspace(vitest);
  }, TIMEOUT);

  beforeEach(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    fake.setStability('SHOP', { quarantineEnabled: true, quarantined: [QUARANTINED] });
    return () => fake.close();
  });

  afterAll(() => workspace.remove());

  it(
    'exits 0 when only a quarantined test failed, which Vitest shows as failed',
    async () => {
      const result = await run({ 'cart.test.js': PASSES + FLAKY }, { config: 'retry: 1' });

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/1 failed/);
      expect(result.stderr).toContain('Exit code 0 instead of 1: only quarantined tests failed');
      const reports = fake.reports();
      expect(
        reports
          .flatMap((report) => report.results)
          .filter((entry) => entry.status === 'failed')
          .map(({ attempt, quarantined, parameters }) => ({ attempt, quarantined, parameters })),
      ).toEqual([
        { attempt: 1, quarantined: true, parameters: undefined },
        { attempt: 2, quarantined: true, parameters: undefined },
      ]);
      expect(reports.at(-1)?.upload).toMatchObject({
        framework: expect.stringMatching(/^vitest \d/) as string,
        finished: true,
        originalExitCode: 1,
        exitCode: 0,
      });
    },
    TIMEOUT,
  );

  it(
    'fails a run of quarantined failures whose Snap build had to be sent, and blames nothing else',
    async () => {
      const result = await run(
        { 'cart.test.js': FLAKY },
        {
          env: {
            PROBARA_SNAP: 'true',
            PROBARA_SNAP_ALLOW_EMPTY: 'true',
            PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE: 'true',
          },
        },
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('its Snap screenshots were not sent');
      expect(result.stderr).not.toContain('coverage threshold');
    },
    TIMEOUT,
  );

  it.each<[string, string, Record<string, string>, string?]>([
    ['another test failed', 'is broken', { 'cart.test.js': FLAKY + BROKEN }],
    ['a test that is not quarantined failed', 'is broken', { 'cart.test.js': BROKEN }],
    [
      'a file did not load',
      'bad.test.js failed outside its tests: no module',
      { 'cart.test.js': FLAKY, 'bad.test.js': "throw new Error('no module');\n" },
    ],
    [
      'an afterAll hook failed',
      'cart.test.js',
      { 'cart.test.js': "afterAll(() => { throw new Error('hook'); });\n" + FLAKY },
    ],
    [
      'a rejection was not handled',
      'Unhandled error: lost',
      {
        'cart.test.js':
          FLAKY +
          "test('rejects later', async () => { void Promise.reject(new Error('lost')); await new Promise((r) => setTimeout(r, 50)); });\n",
      },
    ],
    ['bail stopped the run', 'bail stopped the run', { 'cart.test.js': FLAKY + PASSES }, 'bail: 1'],
    [
      'the global teardown failed',
      'Vitest exits 1 all the same',
      {
        'cart.test.js': FLAKY,
        'global.js': 'export const teardown = () => { process.exitCode = 1; };\n',
      },
      "globalSetup: './global.js'",
    ],
  ])(
    'keeps the exit code when %s',
    async (_name, says, files, config = '') => {
      const result = await run(files, { config });
      expect(result.exitCode).toBe(1);
      expect(result.stdout + result.stderr).toContain(says);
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
          "import { probara } from '@probara/vitest-reporter';\n" +
          'let runs = 0;\nlet hooks = 0;\nbeforeEach(() => { hooks += 1; });\n' +
          PASSES +
          "describe('new', () => {\n" +
          "  test('is fast', () => { runs += 1; if (runs === 2) throw new Error('flaky'); });\n" +
          "  test('is slow', () => new Promise((resolve) => setTimeout(resolve, 400)));\n" +
          "  test('is linked', () => { probara.id('SHOP-9'); });\n" +
          "  test('is linked to a new case', () => { probara.id('SHOP-10'); });\n" +
          "  test('SHOP-11 is titled by a new case', () => {});\n" +
          "  test('opts out', () => { probara.noRepeat(); });\n" +
          "  test('has a snapshot', () => { expect(1).toMatchInlineSnapshot('1'); });\n" +
          "  test.skip('is skipped', () => {});\n" +
          '});\n' +
          "test('SHOP-3 ran every hook', () => { expect(hooks).toBe(22); });\n",
      });

      const lines = (title: string, statuses: string[], repeat = 'new_test') =>
        statuses.map(
          (status, index) =>
            `cart.test.js > new > ${title} | ${String(index + 1)} | ${repeat} | ${status}`,
        );
      expect(entries()).toEqual([
        'cart.test.js > passes | 1 | - | passed',
        ...lines('is fast', ['passed', 'failed', 'passed', 'passed']),
        ...lines('is slow', ['passed', 'passed']),
        ...lines('is linked', ['passed'], '-'),
        ...lines('is linked to a new case', ['passed', 'passed', 'passed', 'passed']),
        ...lines('is titled by a new case', ['passed', 'passed', 'passed', 'passed']),
        ...lines('opts out', ['passed'], '-'),
        ...lines('has a snapshot', ['passed', 'passed', 'passed', 'passed']),
        ...lines('is skipped', ['skipped'], '-'),
        'cart.test.js > ran every hook | 1 | - | passed',
      ]);
      expect(result.stderr).toContain('every new test passed when repeated');
      expect(result.exitCode).toBe(0);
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

  it(
    'exits 1 when a new test always fails in one project and passes in the other',
    async () => {
      fake.setStability('SHOP', {
        repeatNewTests: REPEATS,
        knownTests: [{ caseDisplayId: 'SHOP-1', automationKey: 'cart.test.js > passes' }],
      });
      const project = (name: string) =>
        `{ extends: true, test: { name: '${name}', env: { PROJECT: '${name}' } } }`;
      const result = await run(
        {
          'cart.test.js':
            PASSES +
            "test('is new', () => { if (process.env.PROJECT === 'b') throw new Error('no'); });\n",
        },
        { config: `projects: [${project('a')}, ${project('b')}]` },
      );
      expect(entries().filter((entry) => entry.endsWith('| new_test | passed'))).toHaveLength(4);
      expect(entries().filter((entry) => entry.endsWith('| new_test | failed'))).toHaveLength(4);
      expect(result.exitCode, result.stderr).toBe(1);
      expect(result.stderr).not.toContain('failed and then passed');
    },
    TIMEOUT,
  );

  describe('a new test passes only with an attempt known to have passed', () => {
    const only = async (body: string, config = '') => {
      fake.setStability('SHOP', {
        repeatNewTests: REPEATS,
        knownTests: [{ caseDisplayId: 'SHOP-1', automationKey: 'cart.test.js > passes' }],
      });
      return run({ 'cart.test.js': 'let runs = 0;\n' + PASSES + body }, { config });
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
      [
        'it only fails or skips itself',
        "test('is new', ({ skip }) => { runs += 1; if (runs > 1) skip(); throw new Error('no'); });\n",
        4,
      ],
    ])(
      'exits 1 when %s, with and without retries',
      async (_name, body, attempts) => {
        const result = await only(body);
        expect(result.exitCode, result.stderr).toBe(1);
        expect(result.stderr).not.toContain('failed and then passed');
        expect(entries().filter((entry) => entry.includes('| new_test |'))).toHaveLength(attempts);
        expect(entries().filter((entry) => entry.endsWith('| new_test | passed'))).toEqual([]);

        // A test that Vitest retries, and that skips itself then, is skipped to Vitest.
        if (body.includes('skip()')) return;
        const retried = await only(body, 'retry: 1');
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
