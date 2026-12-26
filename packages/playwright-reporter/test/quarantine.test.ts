/**
 * The exit code of the real `playwright test` with quarantined tests and repeated new tests, against
 * a fake Probara: 0 only when nothing but them failed, and Probara recorded it.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createWorkspace,
  playwrightAtLeast,
  probaraEnv,
  TOKEN,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const TIMEOUT = 120_000;

const TEST = "import { expect, test } from '@playwright/test';\n";
const PASSES = "test('passes', () => {});\n";
const FLAKY = "test('is quarantined', () => { expect(1).toBe(2); });\n";
const BROKEN = "test('is broken', () => { expect(1).toBe(2); });\n";

/** A test that captures a stand-in page, whose screenshot is one byte after the PNG signature. */
const CAPTURES = `
import { probaraSnap } from '@probara/playwright-reporter';
const size = { width: 1280, height: 720 };
const held = {
  hold() {}, pending: () => [], fix() {}, conceal() {}, restore() {},
  facts: () => ({ viewport: size, document: size, colorMode: 'light', mediaType: 'screen', url: 'https://shop.test/', userAgent: '' }),
};
const page = {
  evaluate: async () => false,
  evaluateHandle: async () => ({ evaluate: async (act, given) => act(held, given), dispose: async () => {} }),
  locator: (selector) => ({ selector }),
  screenshot: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
  viewportSize: () => size,
  url: () => 'https://shop.test/',
  context: () => ({ browser: () => ({ browserType: () => ({ name: () => 'chromium' }), version: () => '131.0' }) }),
};
test('is new', async () => { await probaraSnap(page, 'cart'); });
`;

const QUARANTINED = {
  caseDisplayId: 'PRB-7',
  automationKey: 'cart.spec.js > is quarantined',
  title: 'is quarantined',
  parameters: null,
  status: 'flaky' as const,
  source: 'automatic' as const,
};

describe('quarantine and repeats in playwright test', () => {
  let fake: FakeProbara;
  let workspace: Workspace;
  let count = 0;

  /** Runs `files` as a project of their own. */
  async function run(
    files: Record<string, string>,
    options: { config?: string; env?: Record<string, string>; args?: string[] } = {},
  ): Promise<CommandRun> {
    const dir = `run-${(count += 1)}`;
    await mkdir(join(workspace.dir, dir));
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(workspace.dir, dir, name), TEST + content);
    }
    await writeFile(
      join(workspace.dir, dir, 'playwright.config.js'),
      `export default { reporter: [['@probara/playwright-reporter']], ${options.config ?? ''} };\n`,
    );
    return workspace.playwright(['test', '-c', dir, ...(options.args ?? [])], {
      ...probaraEnv(fake.baseUrl),
      ...options.env,
    });
  }

  beforeAll(async () => {
    workspace = await createWorkspace();
  }, TIMEOUT);

  beforeEach(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    fake.setStability('PRB', { quarantineEnabled: true, quarantined: [QUARANTINED] });
    return () => fake.close();
  });

  afterAll(() => workspace.remove());

  it(
    'exits 0 when only a quarantined test failed, which Probara receives as failed and quarantined',
    async () => {
      const result = await run({ 'cart.spec.js': PASSES + FLAKY }, { config: 'retries: 1' });

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain('PRB-7');
      expect(result.stderr).toContain('Exit code 0 instead of 1: only quarantined tests failed');
      const reports = fake.reports();
      expect(
        reports
          .flatMap((report) => report.results)
          .filter((entry) => entry.status === 'failed')
          .map(({ attempt, quarantined, file }) => ({ attempt, quarantined, file })),
      ).toEqual([
        { attempt: 1, quarantined: true, file: 'cart.spec.js' },
        { attempt: 2, quarantined: true, file: 'cart.spec.js' },
      ]);
      expect(reports.at(-1)?.upload).toMatchObject({
        framework: expect.stringMatching(/^playwright \d/) as string,
        finished: true,
        originalExitCode: 1,
        exitCode: 0,
      });
    },
    TIMEOUT,
  );

  it(
    'does not report as failed the tests that maxFailures interrupted',
    async () => {
      const result = await run(
        {
          'cart.spec.js':
            "test('is broken', async () => { await new Promise((end) => setTimeout(end, 1_500)); throw new Error('no'); });\n" +
            "test('is running', () => new Promise((end) => setTimeout(end, 20_000)));\n",
        },
        { config: 'maxFailures: 1, workers: 2, fullyParallel: true' },
      );
      expect(result.exitCode).toBe(1);
      expect(
        fake
          .reports()
          .flatMap((report) => report.results)
          .map(({ automationKey, status, notes }) => [automationKey, status, notes ?? null])
          .sort(),
      ).toEqual([
        ['cart.spec.js > is broken', 'failed', expect.stringContaining('no') as string],
        ['cart.spec.js > is running', 'skipped', 'Interrupted: the run stopped before it ended'],
      ]);
    },
    TIMEOUT,
  );

  it.each<[string, Record<string, string>, string?, string[]?]>([
    ['another test failed', { 'cart.spec.js': FLAKY + BROKEN }],
    ['a test that is not quarantined failed', { 'cart.spec.js': BROKEN }],
    [
      'a file did not load',
      { 'cart.spec.js': FLAKY, 'bad.spec.js': "throw new Error('no module');\n" },
    ],
    [
      'an afterAll hook failed',
      { 'cart.spec.js': "test.afterAll(() => { throw new Error('hook'); });\n" + FLAKY },
    ],
    [
      'its beforeAll hook failed',
      { 'cart.spec.js': "test.beforeAll(() => { throw new Error('hook'); });\n" + FLAKY },
    ],
    [
      'the rest of its serial group did not run',
      { 'cart.spec.js': "test.describe.configure({ mode: 'serial' });\n" + FLAKY + PASSES },
    ],
    [
      'maxFailures left tests out',
      { 'cart.spec.js': FLAKY + PASSES, 'other.spec.js': PASSES },
      'maxFailures: 1, workers: 1',
    ],
    [
      'the probara.ignore() of a failure hides it from Probara',
      {
        'cart.spec.js':
          "import { probara } from '@probara/playwright-reporter';\n" +
          FLAKY +
          "test('is ignored', () => { probara.ignore(); expect(1).toBe(2); });\n",
      },
    ],
    [
      'failOnFlakyTests is on and a test is flaky',
      {
        'cart.spec.js':
          FLAKY + "test('is flaky', ({}, info) => { expect(info.retry).toBe(1); });\n",
      },
      'retries: 1, failOnFlakyTests: true',
    ],
  ])(
    'keeps the exit code when %s',
    async (_name, files, config = '') => {
      const result = await run(files, { config });
      expect(result.exitCode).toBe(1);
      // A file that does not load leaves no test to run, and nothing to report.
      for (const { upload } of fake.reports()) {
        expect(upload).toMatchObject({ originalExitCode: 1, exitCode: 1 });
      }
    },
    TIMEOUT,
  );

  it(
    'says that failOnFlakyTests fails the run, even for a quarantined test',
    async () => {
      const result = await run(
        {
          'cart.spec.js':
            "test('is quarantined', ({}, info) => { expect(info.retry).toBe(1); });\n",
        },
        { config: 'retries: 1, failOnFlakyTests: true' },
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(
        /failOnFlakyTests.*is quarantined.*quarantine does not excuse/i,
      );
    },
    TIMEOUT,
  );

  it(
    'fails a run of quarantined failures whose screenshots had to be sent and were not',
    async () => {
      const files = { 'cart.spec.js': FLAKY + CAPTURES };
      const lost = await run(files, { config: 'retries: 0' });
      expect(lost.stderr).toContain('Could not send');
      expect(lost.exitCode).toBe(0);
      const required = await run(files, {
        env: { PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE: 'true' },
      });
      expect(required.stderr).toContain('Exit code 0 instead of 1');
      expect(required.exitCode).toBe(1);
    },
    TIMEOUT,
  );

  it(
    'keeps the exit code when Probara cannot be reached, or quarantine is off',
    async () => {
      const files = { 'cart.spec.js': FLAKY };
      const offline = await run(files, {
        env: { PROBARA_BASE_URL: 'http://127.0.0.1:9', PROBARA_MAX_RETRIES: '0' },
      });
      expect(offline.exitCode).toBe(1);
      expect(offline.stderr).toMatch(/quarantine/i);

      expect((await run(files, { env: { PROBARA_QUARANTINE: '0' } })).exitCode).toBe(1);
      const dry = await run(files, { env: { PROBARA_QUARANTINE: 'dry-run' } });
      expect(dry.exitCode).toBe(1);
      expect(dry.stderr).toMatch(/dry run/i);
    },
    TIMEOUT,
  );

  describe.runIf(playwrightAtLeast(1, 62))('repeating new tests', () => {
    const REPEATS = {
      enabled: true,
      failOnFlaky: false,
      steps: [
        { underMs: 5_000, repeats: 3 },
        { underMs: 60_000, repeats: 2 },
      ],
      faultyMinTests: 5,
      faultyPercent: 30,
    };
    const known = (name: string) => ({
      caseDisplayId: 'PRB-1',
      automationKey: `cart.spec.js > ${name}`,
    });
    const files = {
      'cart.spec.js':
        PASSES + "test('is new', ({}, info) => { expect(info.repeatEachIndex).not.toBe(1); });\n",
    };
    const entries = () =>
      fake
        .reports()
        .flatMap((report) => report.results)
        .map(({ automationKey, attempt, repeat, status }) => [
          automationKey,
          attempt,
          repeat ?? null,
          status,
        ])
        .sort();

    it(
      'runs the copies of a new test its timeout allows, and passes when one of them passed',
      async () => {
        fake.setStability('PRB', { repeatNewTests: REPEATS, knownTests: [known('passes')] });
        const result = await run(files, {
          config: 'repeatEach: 11',
          env: { PROBARA_REPEAT_NEW_TESTS: '1' },
        });
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain('every new test passed when repeated');
        expect(entries()).toEqual([
          ['cart.spec.js > is new', 1, 'new_test', 'passed'],
          ['cart.spec.js > is new', 2, 'new_test', 'failed'],
          ['cart.spec.js > is new', 3, 'new_test', 'passed'],
          ['cart.spec.js > passes', 1, null, 'passed'],
        ]);
      },
      TIMEOUT,
    );

    it(
      'sends the screenshots of the first copy of a new test only',
      async () => {
        fake.setStability('PRB', { repeatNewTests: REPEATS, knownTests: [known('passes')] });
        const result = await run(
          { 'cart.spec.js': PASSES + CAPTURES },
          {
            config: 'repeatEach: 11',
            env: {
              PROBARA_REPEAT_NEW_TESTS: '1',
              PROBARA_COMMIT: 'a'.repeat(40),
              PROBARA_BRANCH: 'feat/cart',
            },
          },
        );
        expect(result.exitCode).toBe(0);
        expect(entries()).toHaveLength(4);
        const [build] = fake.snapBuilds();
        expect(build?.screenshots).toHaveLength(1);
        expect(build?.screenshots[0]).not.toHaveProperty('repeat');
      },
      TIMEOUT,
    );

    it(
      'sends the screenshots of the next copy when the first one failed before it took them',
      async () => {
        fake.setStability('PRB', { repeatNewTests: REPEATS, knownTests: [known('passes')] });
        const late = CAPTURES.replace(
          "async () => { await probaraSnap(page, 'cart'); }",
          "async ({}, info) => { await probaraSnap(page, 'home'); if (info.repeatEachIndex === 0) throw new Error('no'); await probaraSnap(page, 'cart'); }",
        );
        const result = await run(
          { 'cart.spec.js': PASSES + late },
          {
            config: 'repeatEach: 11',
            env: {
              PROBARA_REPEAT_NEW_TESTS: '1',
              PROBARA_COMMIT: 'a'.repeat(40),
              PROBARA_BRANCH: 'feat/cart',
            },
          },
        );
        expect(result.exitCode).toBe(0);
        const screenshots = fake.snapBuilds()[0]?.screenshots ?? [];
        expect(screenshots.map(({ name }) => name).sort()).toEqual(['cart', 'home']);
        for (const screenshot of screenshots) expect(screenshot).not.toHaveProperty('repeat');
      },
      TIMEOUT,
    );

    const only = async (body: string, config: string) => {
      fake.setStability('PRB', { repeatNewTests: REPEATS, knownTests: [known('passes')] });
      return run(
        { 'cart.spec.js': PASSES + body },
        { config: `repeatEach: 11, ${config}`, env: { PROBARA_REPEAT_NEW_TESTS: '1' } },
      );
    };

    it.each<[string, string, string?]>([
      ['its body always throws', "test('is new', () => { throw new Error('no'); });\n"],
      [
        'a beforeEach always throws',
        "test.beforeEach(({}, info) => { if (info.title === 'is new') throw new Error('no'); });\ntest('is new', () => {});\n",
      ],
      [
        'an afterEach always throws',
        "test.afterEach(({}, info) => { if (info.title === 'is new') throw new Error('no'); });\ntest('is new', () => {});\n",
      ],
      ['it always times out', "test('is new', () => new Promise(() => {}));\n", 'timeout: 700,'],
      [
        'it only fails or skips itself',
        "test('is new', ({}, info) => { test.skip(info.repeatEachIndex > 0); throw new Error('no'); });\n",
      ],
    ])(
      'exits 1 when %s, with and without retries',
      async (_name, body, config = '') => {
        for (const retries of [0, 1]) {
          const result = await only(body, `${config} retries: ${retries}`);
          expect(result.exitCode, result.stderr).toBe(1);
          expect(result.stderr).not.toContain('failed and then passed');
        }
        expect(
          entries().filter(
            ([key, , , status]) => key !== 'cart.spec.js > passes' && status === 'passed',
          ),
        ).toEqual([]);
      },
      TIMEOUT,
    );

    it.each([
      ['the last attempt', 'info.repeatEachIndex === 2'],
      ['every attempt but the last', 'info.repeatEachIndex < 2'],
    ])(
      'exits 0 when it failed in %s only',
      async (_name, fails) => {
        const result = await only(
          `test('is new', ({}, info) => { if (${fails}) throw new Error('no'); });\n`,
          '',
        );
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toContain('1 new test failed and then passed when repeated');
      },
      TIMEOUT,
    );

    it(
      'leaves out every copy when the variable turns off the repeats the config asks for',
      async () => {
        const content = { 'cart.spec.js': PASSES + "test('is new', () => {});\n" };
        const attempts = async (config: string) => {
          fake.setStability('PRB', { repeatNewTests: REPEATS, knownTests: [known('passes')] });
          const before = entries().length;
          const env = { PROBARA_REPEAT_NEW_TESTS: '0' };
          const result = await run(content, { config: `repeatEach: 3, ${config}`, env });
          expect(result.exitCode, result.stderr).toBe(0);
          return entries().length - before;
        };
        const asked = "reporter: [['@probara/playwright-reporter', { repeatNewTests: true }]]";
        expect(await attempts(asked)).toBe(2);
        expect(await attempts('')).toBe(6);
      },
      TIMEOUT,
    );

    describe('by how long the first attempt took', () => {
      const MEASURED = "import { expect, test } from '@probara/playwright-reporter/repeats';\n";
      const STEPS = [
        { underMs: 3_000, repeats: 10 },
        { underMs: 20_000, repeats: 2 },
        { underMs: 60_000, repeats: 1 },
      ];
      const SLOW = "test('is slow', () => new Promise((end) => setTimeout(end, 3_300)));\n";
      const measure = async (
        content: string,
        {
          config = '',
          args = [] as string[],
          failOnFlaky = false,
          head = MEASURED,
          knownNames = ['passes'],
        } = {},
      ) => {
        fake.setStability('PRB', {
          repeatNewTests: { ...REPEATS, failOnFlaky, steps: STEPS },
          knownTests: knownNames.map(known),
        });
        const dir = `run-${(count += 1)}`;
        await mkdir(join(workspace.dir, dir));
        await writeFile(join(workspace.dir, dir, 'cart.spec.js'), head + PASSES + content);
        await writeFile(
          join(workspace.dir, dir, 'playwright.config.js'),
          `export default { repeatEach: 11, reporter: [['json', { outputFile: 'out.json' }], ['@probara/playwright-reporter']], ${config} };\n`,
        );
        return workspace.playwright(['test', '-c', dir, ...args], {
          ...probaraEnv(fake.baseUrl),
          PROBARA_REPEAT_NEW_TESTS: '1',
          PROBARA_CLOSE_RUN: 'false',
        });
      };
      const times = () => {
        const counts: Record<string, number> = {};
        for (const [key] of entries()) {
          const name = String(key).split(' > ').at(-1) ?? '';
          counts[name] = (counts[name] ?? 0) + 1;
        }
        return counts;
      };

      it.each([
        ['one worker', 'workers: 1'],
        ['copies that begin with the first attempt', 'workers: 6, fullyParallel: true'],
      ])(
        'repeats a fast test ten times and a slow one twice, with %s',
        async (_name, config) => {
          const result = await measure(`test('is fast', () => {});\n${SLOW}`, { config });
          expect(result.exitCode, result.stderr).toBe(0);
          expect(times()).toEqual({ passes: 1, 'is fast': 11, 'is slow': 3 });
          expect(entries().every(([, , , status]) => status === 'passed')).toBe(true);
          expect(result.stderr).toContain('Repeating 2 new tests');
          expect(result.stderr).not.toContain('by their timeout');
        },
        TIMEOUT,
      );

      it(
        'measures a test without a timeout, and goes by the timeout without the import',
        async () => {
          const content = "test('is fast', () => {});\n";
          await measure(content, { config: 'timeout: 0' });
          expect(times()).toEqual({ passes: 1, 'is fast': 11 });
          await fake.close();
          fake = await startFakeProbara({ token: TOKEN });
          const plain = await measure(content, { head: TEST });
          expect(times()).toEqual({ passes: 1, 'is fast': 2 });
          expect(plain.stderr).toContain('@probara/playwright-reporter/repeats');
          await fake.close();
          fake = await startFakeProbara({ token: TOKEN });
          await measure(content, { head: TEST, config: 'timeout: 0' });
          expect(times()).toEqual({ passes: 1, 'is fast': 1 });
        },
        TIMEOUT,
      );

      it(
        'runs no beforeEach for a copy that is one too many, nor fails for its afterEach',
        async () => {
          const content =
            "import { appendFileSync } from 'node:fs';\n" +
            "let cart;\ntest.beforeEach(() => { cart = { close() {} }; appendFileSync('hooks.txt', 'x'); });\n" +
            'test.afterEach(() => { cart.close(); });\n' +
            SLOW;
          const result = await measure(content, { config: 'workers: 2' });
          expect(result.exitCode, result.stderr).toBe(0);
          expect(times()).toEqual({ passes: 1, 'is slow': 3 });
          expect(await readFile(join(workspace.dir, 'hooks.txt'), 'utf8')).toBe('xxxx');
        },
        TIMEOUT,
      );

      it.each<[string, string, string, number]>([
        ['always fails', "throw new Error('no');", '', 1],
        ['fails with a retry', "throw new Error('no');", 'retries: 1', 1],
        ['fails once', "if (info.repeatEachIndex === 7) throw new Error('no');", 'workers: 4', 0],
      ])(
        'decides by the attempts that ran when a test %s',
        async (_name, body, config, exitCode) => {
          const content = `test('is new', ({}, info) => { ${body} });\n`;
          const result = await measure(content, { config });
          expect(result.exitCode, result.stderr).toBe(exitCode);
          if (exitCode === 0) {
            expect(entries().filter(([, , , status]) => status === 'failed')).toHaveLength(1);
            expect((await measure(content, { config, failOnFlaky: true })).exitCode).toBe(1);
          }
        },
        TIMEOUT,
      );

      it(
        'measures each project, a serial group and fixtures of the user',
        async () => {
          const result = await measure(
            "test.describe.serial('group', () => {\n" +
              "  test('opens', () => {});\n" +
              "  test('closes', async ({ project }) => { if (project === 'b') await new Promise((end) => setTimeout(end, 3_300)); });\n" +
              '});\n',
            {
              head:
                "import { mergeTests, test as base } from '@playwright/test';\n" +
                "import { test as repeats } from '@probara/playwright-reporter/repeats';\n" +
                'const own = base.extend({ project: async ({}, use, info) => { await use(info.project.name); } });\n' +
                'const test = mergeTests(own, repeats);\n',
              config: "workers: 4, projects: [{ name: 'a' }, { name: 'b' }]",
            },
          );
          expect(result.exitCode, result.stderr).toBe(0);
          expect(times()).toEqual({ passes: 2, opens: 14, closes: 14 });
        },
        TIMEOUT,
      );

      it(
        'leaves the time of beforeAll out of the first attempt',
        async () => {
          const result = await measure(
            "test.describe('group', () => {\n" +
              '  test.beforeAll(() => new Promise((end) => setTimeout(end, 3_300)));\n' +
              "  test('is fast', () => {});\n" +
              '});\n',
            { config: 'workers: 6' },
          );
          expect(result.exitCode, result.stderr).toBe(0);
          expect(times()).toEqual({ passes: 1, 'is fast': 11 });
        },
        TIMEOUT,
      );

      const GROUP = (opens: string) =>
        "test.describe.serial('group', () => {\n" +
        '  let cart;\n' +
        `  test('opens', async ({}, info) => { ${opens} await new Promise((end) => setTimeout(end, 1_900)); cart = 1; });\n` +
        "  test('closes', async () => { expect(cart).toBe(1); await new Promise((end) => setTimeout(end, 1_300)); });\n" +
        '});\n';

      it.each([
        ['every test passes', GROUP(''), 'workers: 3', { passes: 1, opens: 3, closes: 3 }],
        [
          'the first one fails once and a retry fixes it',
          GROUP("if (info.repeatEachIndex + info.retry === 0) throw new Error('no');"),
          'workers: 3, retries: 1',
          { passes: 1, opens: 4, closes: 4 },
        ],
        [
          'the first one fails once, with one worker',
          GROUP("if (info.repeatEachIndex + info.retry === 0) throw new Error('no');"),
          'workers: 1, retries: 1',
          { passes: 1, opens: 4, closes: 4 },
        ],
        [
          'the first one fails once without retries, so the others count as long as they may take',
          GROUP("if (info.repeatEachIndex === 0) throw new Error('no');"),
          'workers: 3',
          { passes: 1, opens: 2, closes: 2 },
        ],
      ])(
        'repeats a serial group whole, by the time of all its tests, when %s',
        async (_name, content, config, expected) => {
          const started = Date.now();
          const result = await measure(content, { config });
          expect(result.exitCode, result.stdout + result.stderr).toBe(0);
          expect(times()).toEqual(expected);
          expect(Date.now() - started).toBeLessThan(45_000);
        },
        TIMEOUT,
      );

      it(
        'repeats a serial group by the time all its tests may take without the import',
        async () => {
          const result = await measure(GROUP(''), { head: TEST, config: 'timeout: 12_000' });
          expect(result.exitCode, result.stderr).toBe(0);
          expect(times()).toEqual({ passes: 1, opens: 2, closes: 2 });
        },
        TIMEOUT,
      );

      it(
        'does not repeat a serial group with a test that is not new',
        async () => {
          const result = await measure(GROUP(''), { knownNames: ['passes', 'group > opens'] });
          expect(result.exitCode, result.stderr).toBe(0);
          expect(times()).toEqual({ passes: 1, opens: 1, closes: 1 });
          expect(result.stderr).toContain(
            '1 new test does not repeat: its serial group has tests that do not',
          );
          expect(result.stderr).not.toContain('set repeatEach');
        },
        TIMEOUT,
      );

      it.each([
        ['the import', MEASURED],
        ['no import', TEST],
      ])(
        'exits 1 when a new test always fails in one project and passes in the other, with %s',
        async (_name, head) => {
          const result = await measure(
            "test('is new', ({}, info) => { if (info.project.name === 'b') throw new Error('no'); });\n",
            { head, config: "projects: [{ name: 'a' }, { name: 'b' }]" },
          );
          expect(result.exitCode, result.stderr).toBe(1);
          expect(result.stderr).not.toContain('failed and then passed');
        },
        TIMEOUT,
      );

      it.each<[string, string, string[]]>([
        ['maxFailures', 'maxFailures: 1, workers: 4', []],
        ['-x', 'workers: 4', ['-x']],
      ])(
        'goes by the timeout with %s, so no copy that is left out counts as a failure',
        async (_name, config, args) => {
          const content =
            'let cart;\ntest.beforeEach(() => { cart = { close() {} }; });\n' +
            'test.afterEach(() => { cart.close(); });\n' +
            SLOW;
          const result = await measure(content, { config, args });
          expect(result.exitCode, result.stderr).toBe(0);
          expect(times()).toEqual({ passes: 1, 'is slow': 2 });
          expect(result.stderr.match(/maxFailures/g)).toHaveLength(1);
        },
        TIMEOUT,
      );

      it(
        'does not repeat a test that calls probara.noRepeat(), and says how without the import',
        async () => {
          const content =
            "import { probara } from '@probara/playwright-reporter';\n" +
            "test('is new', () => { probara.noRepeat(); });\n";
          const result = await measure(content, { config: 'workers: 4' });
          expect(result.exitCode, result.stderr).toBe(0);
          expect(times()).toEqual({ passes: 1, 'is new': 1 });
          expect(result.stderr).not.toContain('probara_no_repeat');
          await fake.close();
          fake = await startFakeProbara({ token: TOKEN });
          const plain = await measure(content, { head: TEST });
          expect(plain.exitCode, plain.stderr).toBe(0);
          expect(times()).toEqual({ passes: 1, 'is new': 2 });
          expect(plain.stderr.match(/probara_no_repeat/g)).toHaveLength(1);
          await fake.close();
          fake = await startFakeProbara({ token: TOKEN });
          const limited = await measure(content, { config: 'maxFailures: 1' });
          expect(limited.exitCode, limited.stderr).toBe(0);
          expect(limited.stderr).toContain(
            "with maxFailures (-x) the repeats are chosen before the run: annotate the test with { type: 'probara_no_repeat' }",
          );
          expect(limited.stderr).not.toContain('import test from');
        },
        TIMEOUT,
      );

      it(
        'does not wait in a shard for a first attempt of another shard',
        async () => {
          const content = "test('is fast', () => {});\n";
          for (const shard of ['1/3', '2/3', '3/3']) {
            const result = await measure(content, {
              config: 'workers: 2, fullyParallel: true',
              args: ['--shard', shard],
            });
            expect(result.exitCode, result.stderr).toBe(0);
          }
          const { 'is fast': fast = 0 } = times();
          expect(fast).toBeGreaterThanOrEqual(2);
          expect(fast).toBeLessThanOrEqual(11);
        },
        TIMEOUT,
      );
    });

    it(
      'takes a test linked to a case that never ran for a new one, and repeats none that opts out',
      async () => {
        fake.setStability('PRB', { repeatNewTests: REPEATS, knownTests: [known('passes')] });
        const result = await run(
          {
            'cart.spec.js':
              PASSES +
              "test('PRB-1 has results', () => {});\n" +
              "test('PRB-8 has none', () => {});\n" +
              "test('is linked', { annotation: { type: 'probara_case', description: 'PRB-9' } }, () => {});\n" +
              "test('opts out', { annotation: { type: 'probara_no_repeat' } }, () => {});\n",
          },
          { config: 'repeatEach: 11', env: { PROBARA_REPEAT_NEW_TESTS: '1' } },
        );
        expect(result.exitCode).toBe(0);
        const copies = (name: string) =>
          [1, 2, 3].map((copy) => [`cart.spec.js > ${name}`, copy, 'new_test', 'passed']);
        expect(entries()).toEqual([
          ...copies('has none'),
          ['cart.spec.js > has results', 1, null, 'passed'],
          ...copies('is linked'),
          ['cart.spec.js > opts out', 1, null, 'passed'],
          ['cart.spec.js > passes', 1, null, 'passed'],
        ]);
      },
      TIMEOUT,
    );

    it(
      'fails the run for a flaky new test when the project asks for it',
      async () => {
        fake.setStability('PRB', {
          repeatNewTests: { ...REPEATS, failOnFlaky: true },
          knownTests: [known('passes')],
        });
        const result = await run(files, {
          config: 'repeatEach: 11',
          env: { PROBARA_REPEAT_NEW_TESTS: '1' },
        });
        expect(result.exitCode).toBe(1);
      },
      TIMEOUT,
    );

    it(
      'runs no copy when the list cannot be read, and leaves repeatEach alone without the option',
      async () => {
        fake.setStability('PRB', { repeatNewTests: REPEATS, knownTests: [known('passes')] });
        await run(files, { config: 'repeatEach: 3, grep: /is new/' });
        expect(entries()).toHaveLength(3);

        const offline = await run(files, {
          config: 'repeatEach: 3',
          env: {
            PROBARA_REPEAT_NEW_TESTS: '1',
            PROBARA_BASE_URL: 'http://127.0.0.1:9',
            PROBARA_MAX_RETRIES: '0',
          },
        });
        expect(offline.exitCode).toBe(0);
        expect(offline.stderr).toContain('Could not read the known tests of PRB');
      },
      TIMEOUT,
    );
  });
});
