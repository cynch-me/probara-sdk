/** `probara run --repeat-command`: repeating the new tests of a tool that writes JUnit. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { configuredEnv, runCli, TOKEN, type CliRun } from './support/run-cli.js';

let fake: FakeProbara;
let dir: string;

const KNOWN = [{ caseDisplayId: 'PRB-1', automationKey: 'Cart > adds' }];

function policy(repeats: object = {}, quarantined: string[] = []) {
  fake.setStability('PRB', {
    knownTests: KNOWN,
    repeatNewTests: { enabled: true, steps: [{ underMs: 5000, repeats: 3 }], ...repeats },
    quarantined: quarantined.map((automationKey) => ({
      caseDisplayId: 'PRB-1',
      automationKey,
      title: automationKey,
      parameters: null,
      status: 'flaky',
      source: 'override',
    })),
  });
}

beforeEach(async () => {
  fake = await startFakeProbara({ token: TOKEN });
  policy();
  dir = mkdtempSync(join(tmpdir(), 'probara-cli-repeat-'));
  writeFileSync(join(dir, 'tests.cjs'), TOOL);
});

afterEach(async () => {
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A test tool: `plan.json` holds how each run of each test ends, the last one for good. The first
 * argument is the test to run, or none for all, and the second the report to write.
 */
const TOOL = `const fs = require('node:fs');
const [only, report = 'main.xml', ...rest] = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync('plan.json', 'utf8'));
const escape = (text) => text.replace(/[&<"]/g, (character) => '&#' + character.charCodeAt(0) + ';');
fs.appendFileSync('calls.jsonl', JSON.stringify([only ?? null, report, ...rest]) + '\\n');
let failed = false;
let cases = '';
for (const [name, ends] of Object.entries(plan)) {
  if (only !== undefined && only !== name) continue;
  const end = ends.length > 1 ? ends.shift() : ends[0];
  if (end === 'silent') process.exit(0);
  if (end === 'crash') process.exit(1);
  failed ||= end === 'fail' || end === 'dirty' || end === 'twins';
  if (end === 'twins') cases += '<testcase classname="Cart" name="' + escape(name) + '" time="0.01"/>';
  const inner = end === 'fail' || end === 'twins' ? '<failure message="no"/>' : end === 'skip' ? '<skipped/>' : '';
  cases += '<testcase classname="Cart" name="' + escape(name) + '" time="0.01">' + inner + '</testcase>';
}
fs.writeFileSync('plan.json', JSON.stringify(plan));
fs.writeFileSync(report, '<testsuites><testsuite name="unit">' + cases + '</testsuite></testsuites>');
process.exit(failed ? 1 : 0);`;

type End = 'pass' | 'fail' | 'skip' | 'silent' | 'crash' | 'dirty' | 'twins';

const NODE = `"${process.execPath}"`;
const REPEAT = `${NODE} tests.cjs {name} {report}`;

async function run(
  tests: Record<string, End[]>,
  { command = REPEAT, args = [] as string[], env = {} } = {},
): Promise<CliRun> {
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({ adds: ['pass'], ...tests }));
  rmSync(join(dir, 'calls.jsonl'), { force: true });
  const result = await runCli(
    [
      'run',
      '--junit',
      'main.xml',
      '--repeat-command',
      command,
      ...args,
      '--',
      process.execPath,
      'tests.cjs',
    ],
    { cwd: dir, env: { ...configuredEnv(fake.baseUrl), ...env } },
  );
  expect(result.stdout + result.stderr).not.toContain(TOKEN);
  return result;
}

const calls = () =>
  readFileSync(join(dir, 'calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as (string | null)[])
    .slice(1);
const sent = (key: string) =>
  fake
    .reports()
    .flatMap(({ results }) => results)
    .filter(({ automationKey }) => automationKey === key)
    .map(({ attempt, repeat, status }) => [attempt, repeat, status]);

describe('probara run --repeat-command', () => {
  it('repeats a new test, which passes when one attempt passed, and sends every attempt', async () => {
    const result = await run({ ships: ['fail', 'fail', 'pass', 'fail'] });
    expect(result.stderr).toContain('Repeating 1 new test');
    expect(result.stderr).toContain('1 new test failed and then passed when repeated');
    expect(result.exitCode).toBe(0);
    expect(calls().map(([name]) => name)).toEqual(['ships', 'ships', 'ships']);
    expect(sent('Cart > ships')).toEqual([
      [1, 'new_test', 'failed'],
      [2, 'new_test', 'failed'],
      [3, 'new_test', 'passed'],
      [4, 'new_test', 'failed'],
    ]);
    expect(sent('Cart > adds')).toEqual([[undefined, undefined, 'passed']]);
  });

  it.each<[string, End[]]>([
    ['never passed', ['fail']],
    ['only skipped itself later', ['fail', 'skip']],
    ['ended without a report later', ['fail', 'silent']],
    ['crashed later', ['fail', 'crash']],
    ['passed in a command that failed', ['fail', 'dirty']],
  ])('fails when a new test %s', async (_name, ends) => {
    for (const failOnFlaky of [false, true]) {
      policy({ failOnFlaky });
      const result = await run({ ships: ends });
      expect(result.exitCode, result.stderr).toBe(1);
      expect(result.stderr).not.toContain('failed and then passed');
    }
  });

  it.each<[string, Record<string, End[]>, string[]?]>([
    ['one of its parameters', { 'pays[eur]': ['pass'], 'pays[usd]': ['fail'] }],
    ['one of two tests with its name', { pays: ['twins'] }],
    [
      'one of its parameters, which --repeat-exclude names',
      { 'pays[eur]': ['pass'], 'pays[usd]': ['fail'] },
      ['--repeat-exclude', 'pays[usd]'],
    ],
    [
      'one of its parameters, and --repeat-exclude names the other',
      { 'pays[eur]': ['pass'], 'pays[usd]': ['fail'] },
      ['--repeat-exclude', 'pays[eur]'],
    ],
  ])('fails when a new test always fails with %s', async (_name, tests, args = []) => {
    const result = await run(tests, { args });
    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stderr).not.toContain('failed and then passed');
  });

  it('fails for a flaky new test when the project says so, also one that passed first', async () => {
    policy({ failOnFlaky: true });
    expect((await run({ ships: ['fail', 'pass'] })).exitCode).toBe(1);
    const later = await run({ ships: ['pass', 'fail', 'pass'] });
    expect(later.exitCode, later.stderr).toBe(1);
    expect(later.stderr).toContain('Cart > ships');
    policy();
    const allowed = await run({ ships: ['pass', 'fail', 'pass'] });
    expect(allowed.exitCode).toBe(0);
    expect(allowed.stderr).toContain('1 new test passed and then failed when repeated');
  });

  it('keeps the failure of another test, unless it is quarantined', async () => {
    const tests: Record<string, End[]> = { ships: ['fail', 'pass'], adds: ['fail'] };
    expect((await run(tests)).exitCode).toBe(1);
    policy({}, ['Cart > adds']);
    expect((await run(tests)).exitCode).toBe(0);
  });

  it('repeats nothing that is known, excluded, skipped, or not to repeat', async () => {
    const nothing = async (tests: Record<string, End[]>, options = {}) => {
      await run(tests, options);
      expect(calls()).toEqual([]);
    };
    await nothing({});
    await nothing({ ships: ['skip'] });
    await nothing({ ships: ['pass'] }, { args: ['--repeat-exclude', 'Cart.sh*'] });
    await nothing({ ships: ['pass'] }, { args: ['--repeat-exclude', 'ships'] });
    await nothing({ ships: ['pass'] }, { env: { PROBARA_REPEAT_NEW_TESTS: '0' } });
    await nothing({ ships: ['pass'] }, { env: { PROBARA_ENABLED: '0' } });
    await nothing(
      Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`t${index}`, ['pass']])),
    );
    policy({ enabled: false });
    await nothing({ ships: ['pass'] });
    policy();
    await run({ ships: ['pass'] }, { args: ['--repeat-exclude', 'hip'] });
    expect(calls()).toHaveLength(3);
  });

  it('reads the reports of --junit when the command has no {report}', async () => {
    const result = await run({ ships: ['fail', 'pass'] }, { command: `${NODE} tests.cjs {name}` });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(sent('Cart > ships')).toHaveLength(4);
  });

  it('repeats in a dry run, and sends nothing', async () => {
    const result = await run({ ships: ['fail', 'pass'] }, { args: ['--dry-run'] });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain('1 new test failed and then passed when repeated');
    expect(calls()).toHaveLength(3);
    expect(new Set(fake.requests.map(({ route }) => route))).toEqual(
      new Set(['stabilityPolicy', 'knownTests']),
    );
    expect((await run({ ships: ['fail'] }, { args: ['--dry-run'] })).exitCode).toBe(1);
  });

  const NASTY = [
    'has spaces',
    `"double" 'single'`,
    '$(node -e x>pwned)',
    '`touch pwned`',
    '; touch pwned; #',
    '& echo x > pwned & rem',
    '| echo x > pwned',
    '" & echo x > pwned & "',
    '%PATH% ^ !PATH!',
    '{id} {report} $& $1',
    'back\\slash\\',
  ];

  it('gives the names of the tests as they are, whatever they hold', async () => {
    const before = readdirSync(dir).length;
    await run(Object.fromEntries(NASTY.map((name) => [name, ['pass' as const]])));
    expect(new Set(calls().map(([name]) => name))).toEqual(new Set(NASTY));
    expect(existsSync(join(dir, 'pwned'))).toBe(false);
    // The plan, the calls and the report.
    expect(readdirSync(dir)).toHaveLength(before + 3);
  });

  it.runIf(process.platform === 'win32')(
    'gives them to a batch file too, without a quote',
    async () => {
      mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
      const batch = `@"${process.execPath}" "${join(dir, 'tests.cjs')}" %*\r\n`;
      writeFileSync(join(dir, 'tool.cmd'), batch);
      writeFileSync(join(dir, 'node_modules', '.bin', 'tool.cmd'), batch);
      const tests = Object.fromEntries(NASTY.map((name) => [name, ['pass' as const]]));
      const plain = await run(tests, { command: './tool {name} {report}' });
      expect(new Set(calls().map(([name]) => name))).toEqual(
        new Set(NASTY.filter((name) => !name.includes('"'))),
      );
      expect(plain.stderr).toContain('its name has a quote, which a batch file cannot take');
      expect(existsSync(join(dir, 'pwned'))).toBe(false);
    },
  );

  it('never lets a name become an option of the command', async () => {
    const result = await run({ '--eval=1': ['pass'] });
    expect(calls()).toEqual([]);
    expect(result.stderr).toContain('its name would be read as an option');
  });

  it.each([
    ['', 'is empty'],
    ['{name}', 'starts with a placeholder'],
    ['tool {report}', 'must name the test'],
    ['tool {nombre} {name}', 'has no placeholder {nombre}'],
    ['tool "{name}', 'not closed'],
    ['sh -c "tool {name}"', 'script of a shell'],
    ['env X=1 bash -ec "tool {name}"', 'script of a shell'],
    ['cmd /c tool {name}', 'script of a shell'],
    ['powershell.exe -Command "tool {id}"', 'script of a shell'],
  ])('is a usage error (2) for %j, before the command runs', async (command, message) => {
    const result = await run({}, { command });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(message);
    expect(existsSync(join(dir, 'main.xml'))).toBe(false);
  });

  it('needs --junit, and --repeat-exclude needs the command', async () => {
    for (const args of [
      ['--repeat-command', REPEAT],
      ['--junit', '*.xml', '--repeat-exclude', 'x'],
    ]) {
      const result = await runCli(['run', ...args, '--', process.execPath, 'tests.cjs'], {
        cwd: dir,
        env: configuredEnv(fake.baseUrl),
      });
      expect(result.exitCode).toBe(2);
    }
  });
});
