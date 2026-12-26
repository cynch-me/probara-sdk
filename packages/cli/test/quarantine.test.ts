/** Quarantine in `import junit` and in `probara run`, against a fake Probara and real commands. */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  pullRequestJobEnv,
  startFakeProbara,
  type FakeProbara,
} from '@probara/test-support/fake-probara';
import { configuredEnv, runCli, TOKEN, type CliRun } from './support/run-cli.js';

let fake: FakeProbara;
let dir: string;

beforeEach(async () => {
  fake = await startFakeProbara({ token: TOKEN });
  fake.setStability('PRB', {
    quarantined: [
      {
        caseDisplayId: 'PRB-7',
        automationKey: 'Cart > pays',
        title: 'pays',
        parameters: null,
        status: 'flaky',
        source: 'automatic',
      },
    ],
  });
  dir = mkdtempSync(join(tmpdir(), 'probara-cli-quarantine-'));
});

afterEach(async () => {
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

const failing = (name: string) =>
  `<testcase classname="Cart" name="${name}"><failure message="${name} broke"/></testcase>`;
const passing = (name: string) => `<testcase classname="Cart" name="${name}"/>`;
const report = (...testcases: string[]) =>
  `<testsuites><testsuite name="unit">${testcases.join('')}</testsuite></testsuites>`;

const ONLY_QUARANTINED = report(failing('pays'), passing('adds'));
const ANOTHER_FAILURE = report(failing('pays'), failing('ships'));
const NOT_QUARANTINED = report(failing('ships'));

const cli = async (
  args: string[],
  env: Record<string, string | undefined> = {},
): Promise<CliRun> => {
  const run = await runCli(args, { cwd: dir, env: { ...configuredEnv(fake.baseUrl), ...env } });
  expect(run.stdout + run.stderr).not.toContain(TOKEN);
  return run;
};
const sent = () => fake.reports().flatMap(({ results }) => results);
const uploads = () => fake.reports().map(({ upload }) => upload);

describe('probara import junit --fail-on-failed-tests', () => {
  const importReport = (xml: string, args: string[] = [], env = {}) => {
    writeFileSync(join(dir, 'report.xml'), xml);
    return cli(['import', 'junit', 'report.xml', '--fail-on-failed-tests', ...args], env);
  };

  it('exits 0 when only quarantined tests failed, and sends them as failed and quarantined', async () => {
    const run = await importReport(ONLY_QUARANTINED, ['--variant', 'linux', '--job', 'unit']);
    expect(run.stderr).toContain('Cart > pays (PRB-7): flaky');
    expect(run.stderr).toContain('Exit code 0 instead of 3: only quarantined tests failed');
    expect(run.exitCode).toBe(0);
    expect(sent()).toMatchObject([
      { automationKey: 'Cart > pays', status: 'failed', quarantined: true },
      { automationKey: 'Cart > adds', status: 'passed' },
    ]);
    expect(uploads()[0]).toMatchObject({
      framework: 'junit',
      variant: 'linux',
      job: 'unit',
    });
    expect(uploads().at(-1)).toMatchObject({ finished: true, originalExitCode: 3, exitCode: 0 });
    expect(fake.requestsTo('stabilityPolicy')[0]?.body).toMatchObject({ variant: 'linux' });
  });

  it.each([
    ['another test failed', ANOTHER_FAILURE],
    ['the failed test is not quarantined', NOT_QUARANTINED],
    [
      'a hook failed too',
      report(failing('pays'), failing('&quot;before all&quot; hook for &quot;ships&quot;')),
    ],
    [
      'the suite counts a failure no testcase has',
      `<testsuite name="unit" tests="1" failures="1" errors="1">${failing('pays')}</testsuite>`,
    ],
  ])('exits 3 when %s', async (_why, xml) => {
    expect((await importReport(xml)).exitCode).toBe(3);
  });

  it('exits 3 when quarantine is off, and says what it would do in a dry run of it', async () => {
    expect((await importReport(ONLY_QUARANTINED, ['--quarantine', 'off'])).exitCode).toBe(3);
    expect(fake.requestsTo('stabilityPolicy')).toHaveLength(0);
    expect((await importReport(ONLY_QUARANTINED, [], { PROBARA_QUARANTINE: '0' })).exitCode).toBe(
      3,
    );
    const dry = await importReport(ONLY_QUARANTINED, ['--quarantine', 'dry-run']);
    expect(dry.exitCode).toBe(3);
    expect(dry.stderr).toContain('Quarantine dry run: it would excuse the failures');
    expect(dry.stderr).toContain('Exit 3: 1 result failed or blocked');
  });

  it('gives the case and the link of each failed test in the summary', async () => {
    const link = (id: string) => `${fake.baseUrl}/projects/PRB?case=${id}`;
    const pays = { title: 'Cart > pays', caseDisplayId: 'PRB-7', url: link('PRB-7') };
    const dry = await importReport(ANOTHER_FAILURE, ['--dry-run', '--json']);
    expect(JSON.parse(dry.stdout)).toMatchObject({
      failedTests: [
        { ...pays, quarantined: true },
        { title: 'Cart > ships', automationKey: 'Cart > ships', quarantined: false },
      ],
    });
    const run = await importReport(ANOTHER_FAILURE, ['--json', '--summary-file', 'summary.json']);
    const document = JSON.parse(run.stdout) as { summary: { failedTests: object[] } };
    const ships = { title: 'Cart > ships', caseDisplayId: 'PRB-101', url: link('PRB-101') };
    expect(document).toMatchObject({
      summary: {
        failedTests: [
          { ...pays, error: 'pays broke', quarantined: true },
          { ...ships, error: 'ships broke', quarantined: false },
        ],
        quarantine: { quarantined: [pays], blocking: [ships] },
      },
    });
    expect(JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'))).toEqual(document);
  });

  it('gives the file and the line of each failed test, as its tool counts them', async () => {
    const located = (name: string, attributes: string) =>
      failing(name).replace('<testcase', `<testcase ${attributes}`);
    const phpunit = report(
      located('pays', 'file="tests/CartTest.php" line="14"'),
      located('ships', 'file="tests/CartTest.php" line="soon"'),
      located('adds', 'line="3"'),
    );
    const files = [
      { title: 'Cart > pays', file: 'tests/CartTest.php', line: 14 },
      { title: 'Cart > ships', file: 'tests/CartTest.php' },
      { title: 'Cart > adds' },
    ];
    const placeOf = ({ title, file, line }: { title: string; file?: string; line?: number }) => ({
      title,
      ...(file === undefined ? {} : { file }),
      ...(line === undefined ? {} : { line }),
    });
    interface Failed {
      failedTests: { title: string; file?: string; line?: number }[];
    }
    const run = await importReport(phpunit, ['--json']);
    const { summary } = JSON.parse(run.stdout) as { summary: Failed };
    expect(summary.failedTests.map(placeOf)).toEqual(files);
    const dry = await importReport(phpunit, ['--dry-run', '--json']);
    const { failedTests } = JSON.parse(dry.stdout) as Failed;
    expect(failedTests.map(placeOf)).toEqual(files);
    // pytest counts lines from 0.
    const pytest = phpunit.replace('name="unit"', 'name="pytest"');
    const counted = JSON.parse((await importReport(pytest, ['--json'])).stdout) as {
      summary: Failed;
    };
    expect(counted.summary.failedTests[0]).toMatchObject({ line: 15 });
    const sent = fake.requestsTo('report').map(({ body }) => JSON.stringify(body));
    expect(sent).toHaveLength(2);
    expect(sent.join('')).not.toContain('"line"');
  });

  it('reads the cases of the run only for a summary somebody asked for', async () => {
    await importReport(ANOTHER_FAILURE);
    expect(fake.requestsTo('caseKeys')).toHaveLength(0);
  });

  it('is not excused by the quarantine of another repository', async () => {
    fake.setStability('PRB', {
      quarantined: [
        {
          caseDisplayId: 'PRB-7',
          automationKey: 'Cart > pays',
          title: 'pays',
          parameters: null,
          status: 'flaky',
          source: 'automatic',
          repository: 'acme/shop',
        },
      ],
    });
    const from = (repository: string) => ({ PROBARA_REPOSITORY: repository });
    expect((await importReport(ONLY_QUARANTINED, [], from('acme/shop'))).exitCode).toBe(0);
    expect((await importReport(ONLY_QUARANTINED, [], from('acme/web'))).exitCode).toBe(3);
  });

  it('fails when Probara cannot be reached', async () => {
    await fake.close();
    const offline = await importReport(ONLY_QUARANTINED);
    expect(offline.exitCode).toBe(1);
    expect(offline.stderr).toContain('Exit 1: reporting to Probara failed');
    expect(offline.stderr).not.toMatch(/exit code/i);
    fake = await startFakeProbara({ token: TOKEN });
  });

  it('says only the final exit code when the report fails after the policy was read', async () => {
    fake.fail('report', { status: 500 });
    for (const code of [[], ['--quarantine', 'dry-run'], ['--test-exit-code', '0']]) {
      const refused = await importReport(ONLY_QUARANTINED, [...code, '--max-retries', '0']);
      expect(refused.exitCode, refused.stderr).toBe(1);
      expect(refused.stderr).toContain('Exit 1: reporting to Probara failed');
      expect(refused.stderr).not.toMatch(/exit code/i);
    }
  });

  it('exits as quarantine says in a dry run, and sends nothing', async () => {
    const run = await importReport(ONLY_QUARANTINED, ['--dry-run', '--json']);
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      dryRun: true,
      exitCode: 0,
      quarantine: {
        status: 'excused',
        exitCode: 0,
        quarantined: [{ caseDisplayId: 'PRB-7' }],
      },
    });
    const blocked = await importReport(ANOTHER_FAILURE, ['--dry-run', '--json']);
    expect(blocked.exitCode).toBe(3);
    expect(blocked.stderr).toContain('Exit 3: 2 results failed or blocked');
    expect(JSON.parse(blocked.stdout)).toMatchObject({ exitCode: 3 });
    const outside = `<testsuite name="unit" tests="1" failures="1" errors="1">${failing('pays')}</testsuite>`;
    expect((await importReport(outside, ['--dry-run'])).exitCode).toBe(3);
    const unsent = await importReport(ONLY_QUARANTINED, ['--dry-run', '--status-filter', 'failed']);
    expect(unsent.exitCode).toBe(3);
    expect(new Set(fake.requests.map(({ route }) => route))).toEqual(new Set(['stabilityPolicy']));
  });

  it('keeps the exit code in a dry run that only logs, or that cannot read the policy', async () => {
    const logged = await importReport(ONLY_QUARANTINED, ['--dry-run', '--quarantine', 'dry-run']);
    expect(logged.stderr).toContain('Quarantine dry run: the exit code stays 3 and would be 0');
    expect(logged.exitCode).toBe(3);
    const noToken = await importReport(ONLY_QUARANTINED, ['--dry-run'], {
      PROBARA_API_TOKEN: undefined,
    });
    expect(noToken.stderr).toContain('Quarantine was not read');
    expect(noToken.exitCode).toBe(3);
    await fake.close();
    const offline = await importReport(ONLY_QUARANTINED, ['--dry-run']);
    expect(offline.stderr).toContain('Quarantine was not applied');
    expect(offline.exitCode).toBe(3);
    fake = await startFakeProbara({ token: TOKEN });
  });

  it('decides the exit code of the tests as probara run does with --test-exit-code', async () => {
    const after = async (xml: string, code: number | string, ...args: string[]) => {
      writeFileSync(join(dir, 'report.xml'), xml);
      return cli(['import', 'junit', 'report.xml', '--test-exit-code', String(code), ...args]);
    };
    const excused = await after(ONLY_QUARANTINED, 1);
    expect(excused.stderr).toContain('Exit code 0 instead of 1: only quarantined tests failed');
    expect(excused.exitCode).toBe(0);
    expect(uploads().at(-1)).toMatchObject({ finished: true, originalExitCode: 1, exitCode: 0 });

    const blocked = await after(ANOTHER_FAILURE, 7);
    expect(blocked.stderr).toContain('Exit 7: 2 results failed or blocked');
    expect(blocked.exitCode).toBe(7);

    const crashed = await after(report(passing('adds')), 5);
    expect(crashed.stderr).toContain('Exit 5: no test of the reports failed (--test-exit-code)');
    expect(crashed.exitCode).toBe(5);
    expect(uploads().at(-1)).toMatchObject({ originalExitCode: 5, exitCode: 5 });

    const killed = await after(ONLY_QUARANTINED, 137);
    expect(killed.stderr).toContain('the exit code 137 says the command crashed');
    expect(killed.exitCode).toBe(137);
    const pytest = ONLY_QUARANTINED.replace('<testsuites>', '<testsuites name="pytest tests">');
    expect((await after(pytest, 2)).exitCode).toBe(2);
    expect((await after(pytest, 2, '--failed-tests-exit-code', '2')).exitCode).toBe(0);

    expect((await after(ONLY_QUARANTINED, 1, 'none/*.xml')).exitCode).toBe(1);
    expect((await after(NOT_QUARANTINED, 0)).exitCode).toBe(0);
    expect((await after(NOT_QUARANTINED, 0, '--fail-on-failed-tests')).exitCode).toBe(3);
    expect((await after(ANOTHER_FAILURE, 256)).exitCode).toBe(1);
    expect((await after(ONLY_QUARANTINED, 1, '--dry-run')).exitCode).toBe(0);
    expect((await after(report(passing('adds')), 5, '--dry-run')).exitCode).toBe(5);
    expect((await after(ONLY_QUARANTINED, 'one')).exitCode).toBe(2);
  });

  it('keeps the exit code of the tests without a report, without Probara and from the variable', async () => {
    writeFileSync(join(dir, 'report.xml'), ONLY_QUARANTINED);
    const variable = { PROBARA_TEST_EXIT_CODE: '4' };
    const none = ['import', 'junit', 'none/*.xml', '--allow-empty'];
    expect((await cli(none, variable)).exitCode).toBe(4);
    expect((await cli(none, { PROBARA_TEST_EXIT_CODE: ' ' })).exitCode).toBe(0);
    const wrong = await cli(none, { PROBARA_TEST_EXIT_CODE: 'x' });
    expect(wrong.stderr).toContain('PROBARA_TEST_EXIT_CODE must be a whole number');
    expect(wrong.exitCode).toBe(2);
    const imported = ['import', 'junit', 'report.xml'];
    const off = await cli(imported, { ...variable, PROBARA_ENABLED: 'false' });
    expect(off.exitCode).toBe(4);
    expect((await cli([...imported, '--test-exit-code', '6'], variable)).exitCode).toBe(0);
    await fake.close();
    const offline = await cli(imported, variable);
    expect(offline.stderr).toContain('Reporting to Probara failed');
    expect(offline.exitCode).toBe(4);
    fake = await startFakeProbara({ token: TOKEN });
  });

  it('takes the CI run from --ci-run-id, and warns when a CI gives none', async () => {
    const other = { CI: 'true' };
    const without = await importReport(report(passing('adds')), [], other);
    expect(without.stderr).toContain('set PROBARA_CI_RUN_ID');
    const run = await importReport(report(passing('adds')), ['--ci-run-id', 'nightly-7'], other);
    expect(run.stderr).not.toContain('PROBARA_CI_RUN_ID');
    expect(uploads().at(-1)).toMatchObject({ ci: true, ciRunId: 'nightly-7' });
    const ignored = await importReport(report(), ['--ci-run-id', '7', '--no-source'], other);
    expect(ignored.stderr).toContain('Ignored --ci-run-id: --no-source sends no source');
  });

  it('judges a test by its last attempt', async () => {
    const xml = report(
      '<testcase classname="Cart" name="ships"><flakyFailure message="late"/></testcase>',
    );
    expect((await importReport(xml)).exitCode).toBe(0);
    expect(sent()).toMatchObject([
      { status: 'failed', attempt: 1 },
      { status: 'passed', attempt: 2 },
    ]);
  });

  it('writes the summary to a file, and accepts no file at all when asked', async () => {
    await importReport(ONLY_QUARANTINED, ['--summary-file', 'out/summary.json']);
    expect(JSON.parse(readFileSync(join(dir, 'out/summary.json'), 'utf8'))).toMatchObject({
      status: 'completed',
      exitCode: 0,
      tests: { failed: 1, passed: 1 },
      summary: { quarantine: { status: 'excused', originalExitCode: 3, exitCode: 0 } },
    });
    await importReport(ANOTHER_FAILURE, ['--summary-file', 'out/summary.json']);
    expect(JSON.parse(readFileSync(join(dir, 'out/summary.json'), 'utf8'))).toMatchObject({
      summary: { quarantine: { blocking: [{ title: 'Cart > ships', error: 'ships broke' }] } },
    });
    expect((await cli(['import', 'junit', 'none/*.xml'])).exitCode).toBe(2);
    expect((await cli(['import', 'junit', 'none/*.xml', '--allow-empty'])).exitCode).toBe(0);
  });
});

/** A node command that writes `files` (path, text), then ends with `code` or by a signal. */
function command(files: Record<string, string>, code: number | string): string[] {
  const end =
    typeof code === 'number' ? `process.exit(${code})` : `process.kill(process.pid, '${code}')`;
  writeFileSync(
    join(dir, 'tests.cjs'),
    `const fs = require('node:fs');
for (const [path, text] of Object.entries(${JSON.stringify(files)})) fs.writeFileSync(path, text);
${end};`,
  );
  return [process.execPath, 'tests.cjs'];
}

describe('probara run', () => {
  const run = (
    files: Record<string, string>,
    code: number | string,
    args: string[] = ['--junit', '*.xml'],
    env: Record<string, string | undefined> = {},
  ) => cli(['run', ...args, '--', ...command(files, code)], env);

  it('exits 0 when the command failed only because of quarantined tests', async () => {
    const result = await run({ 'a.xml': ONLY_QUARANTINED, 'b.xml': report(passing('lists')) }, 1);
    expect(result.stderr).toContain('Exit code 0 instead of 1: only quarantined tests failed');
    expect(result.exitCode).toBe(0);
    expect(sent()).toHaveLength(3);
    expect(uploads().at(-1)).toMatchObject({ originalExitCode: 1, exitCode: 0 });
  });

  it('keeps the exit code of a command that passed, and of one with other failures', async () => {
    expect((await run({ 'a.xml': report(passing('adds')) }, 0)).exitCode).toBe(0);
    expect((await run({ 'a.xml': ANOTHER_FAILURE }, 1)).exitCode).toBe(1);
    expect((await run({ 'a.xml': NOT_QUARANTINED }, 7)).exitCode).toBe(7);
  });

  it.each<[string, Record<string, string>, number | string, string]>([
    ['wrote no report', {}, 1, 'the command wrote no report at *.xml'],
    ['wrote an empty file', { 'a.xml': '' }, 1, 'a.xml: '],
    ['wrote a report without tests', { 'a.xml': report() }, 1, 'a.xml holds no test'],
    [
      'wrote one report and cut another',
      { 'a.xml': ONLY_QUARANTINED, 'b.xml': '<testsuites><testsuite><testcase name="x">' },
      1,
      'b.xml: not well-formed XML',
    ],
    [
      'failed and no test did',
      { 'a.xml': report(passing('adds')) },
      1,
      'no test of the reports failed',
    ],
    ['crashed', { 'a.xml': ONLY_QUARANTINED }, 134, 'the exit code 134 says the command crashed'],
    [
      'exits with a code its tool has for something else',
      { 'a.xml': ONLY_QUARANTINED.replace('<testsuites>', '<testsuites name="pytest tests">') },
      2,
      'pytest exits 1 when tests fail, not 2',
    ],
  ])('keeps the exit code when the command %s', async (_why, files, code, reason) => {
    const result = await run(files, code);
    expect(result.stderr).toContain(reason);
    expect(result.exitCode).toBe(code);
  });

  it.skipIf(process.platform === 'win32')('keeps the code of a signal', async () => {
    const result = await run({ 'a.xml': ONLY_QUARANTINED }, 'SIGTERM');
    expect(result.stderr).toContain('the command was ended by SIGTERM');
    expect(result.exitCode).toBe(143);
  });

  it('ignores a report that was there before the command, and keeps the exit code', async () => {
    writeFileSync(join(dir, 'old.xml'), ONLY_QUARANTINED);
    const stale = await run({}, 1);
    expect(stale.stderr).toContain(
      'old.xml was there before the command, which did not write it again',
    );
    expect(stale.exitCode).toBe(1);
    expect(sent()).toHaveLength(0);
    expect((await run({ 'old.xml': ONLY_QUARANTINED }, 1)).exitCode).toBe(0);
  });

  it('does not excuse a parent test of Go that failed by itself next to a quarantined subtest', async () => {
    fake.setStability('PRB', {
      quarantined: [
        {
          caseDisplayId: 'PRB-7',
          automationKey: 'shop > TestCart > pays',
          title: 'pays',
          parameters: null,
          status: 'flaky',
          source: 'automatic',
        },
      ],
    });
    const go = (own: string) => `<testsuites><testsuite name="shop" tests="2" failures="2">
<properties><property name="go.version" value="go1.26.1"/></properties>
<testcase classname="shop" name="TestCart/pays"><failure message="Failed">=== RUN   TestCart/pays&#xA;    cart_test.go:5: no&#xA;--- FAIL: TestCart/pays (0.00s)&#xA;</failure></testcase>
<testcase classname="shop" name="TestCart"><failure message="Failed">=== RUN   TestCart&#xA;${own}--- FAIL: TestCart (0.00s)&#xA;</failure></testcase>
</testsuite></testsuites>`;
    expect((await run({ 'a.xml': go('') }, 1)).exitCode).toBe(0);
    const own = await run({ 'a.xml': go('    cart_test.go:12: the total is wrong&#xA;') }, 1);
    expect(own.stderr).toContain('TestCart');
    expect(own.exitCode).toBe(1);
  });

  it('takes the exit code a script has for failed tests', async () => {
    const pytest = ONLY_QUARANTINED.replace('<testsuites>', '<testsuites name="pytest tests">');
    const args = ['--junit', '*.xml', '--failed-tests-exit-code', '2'];
    expect((await run({ 'a.xml': pytest }, 2, args)).exitCode).toBe(0);
    expect((await run({ 'a.xml': pytest }, 1, args)).exitCode).toBe(1);
  });

  it('keeps the exit code when Probara cannot be reached, is not configured or is turned off', async () => {
    const files = { 'a.xml': ONLY_QUARANTINED };
    const unconfigured = await run(files, 1, undefined, { PROBARA_API_TOKEN: undefined });
    expect(unconfigured.stderr).toContain('Nothing was sent, and the exit code stays 1');
    expect(unconfigured.exitCode).toBe(1);
    expect((await run(files, 1, undefined, { PROBARA_ENABLED: 'false' })).exitCode).toBe(1);
    expect((await run(files, 1, undefined, { PROBARA_QUARANTINE: '0' })).exitCode).toBe(1);
    await fake.close();
    const offline = await run(files, 1);
    expect(offline.stderr).toContain('The exit code stays 1');
    expect(offline.exitCode).toBe(1);
    fake = await startFakeProbara({ token: TOKEN });
  });

  it('exits as quarantine says in a dry run, and sends nothing', async () => {
    const args = ['--junit', '*.xml', '--dry-run'];
    const excused = await run({ 'a.xml': ONLY_QUARANTINED }, 1, [
      ...args,
      '--summary-file',
      's.json',
    ]);
    expect(excused.stderr).toContain('Exit code 0 instead of 1: only quarantined tests failed');
    expect(excused.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 's.json'), 'utf8'))).toMatchObject({
      dryRun: true,
      exitCode: 0,
      command: { exitCode: 1 },
    });
    expect((await run({ 'a.xml': ANOTHER_FAILURE }, 1, args)).exitCode).toBe(1);
    expect((await run({ 'a.xml': ONLY_QUARANTINED }, 134, args)).exitCode).toBe(134);
    const logged = await run({ 'a.xml': ONLY_QUARANTINED }, 1, [
      ...args,
      '--quarantine',
      'dry-run',
    ]);
    expect(logged.stderr).toContain('the exit code stays 1 and would be 0');
    expect(logged.exitCode).toBe(1);
    expect(new Set(fake.requests.map(({ route }) => route))).toEqual(new Set(['stabilityPolicy']));
    await fake.close();
    const offline = await run({ 'a.xml': ONLY_QUARANTINED }, 1, args);
    expect(offline.stderr).toContain('Quarantine was not applied');
    expect(offline.exitCode).toBe(1);
    fake = await startFakeProbara({ token: TOKEN });
  });

  it('stops the reporters of the command from sending in a dry run', async () => {
    const core = pathToFileURL(createRequire(import.meta.url).resolve('@probara/core')).href;
    const reporter = `
      import { createReporter, verdictFileOf, writeRunVerdict } from '${core}';
      const reporter = createReporter();
      const failed = { identity: { titlePath: ['Cart', 'pays'] }, status: 'failed' };
      reporter.addResult(failed);
      const { quarantine } = await reporter.complete({ failures: [failed] });
      writeRunVerdict(verdictFileOf(process.env), {
        client: 'fake', status: quarantine.status, exitCodes: [1],
      });
      process.exit(1);`;
    writeFileSync(join(dir, 'reporter.mjs'), reporter);
    const wrapped = (...args: string[]) =>
      cli(['run', ...args, '--', process.execPath, 'reporter.mjs']);
    expect((await wrapped('--dry-run')).exitCode).toBe(0);
    expect(fake.requests.map(({ route }) => route)).toEqual(['stabilityPolicy']);
    expect((await wrapped()).exitCode).toBe(0);
    expect(sent()).toHaveLength(1);
  });

  it('reads a Bazel build, whose exit code for failed tests is 3', async () => {
    const xml = join(dir, 'test.xml');
    const id = { label: '//shop:cart_test', run: 1, shard: 1, attempt: 1 };
    const events = [
      {
        id: { testResult: id },
        testResult: {
          status: 'FAILED',
          testActionOutput: [{ name: 'test.xml', uri: pathToFileURL(xml).href }],
        },
      },
      { id: { buildFinished: {} }, finished: { exitCode: { name: 'TESTS_FAILED', code: 3 } } },
    ];
    fake.setStability('PRB', {
      quarantined: [
        {
          caseDisplayId: 'PRB-7',
          automationKey: 'shop:cart_test > Cart > pays',
          title: 'pays',
          parameters: null,
          status: 'broken',
          source: 'override',
        },
      ],
    });
    const files = {
      [xml]: ONLY_QUARANTINED,
      'bep.json': events.map((event) => JSON.stringify(event)).join('\n'),
    };
    expect((await run(files, 3, ['--bazel', 'bep.json'])).exitCode).toBe(0);
    expect((await run(files, 1, ['--bazel', 'bep.json'])).exitCode).toBe(1);
  });

  it('believes the verdict of a reporter that cannot change the exit code of its tool', async () => {
    const verdict = (status: string, exitCodes: number[], code: number) => {
      writeFileSync(
        join(dir, 'tool.cjs'),
        `require('node:fs').appendFileSync(process.env.PROBARA_RUN_VERDICT_FILE, JSON.stringify(${JSON.stringify({ client: 'probara-cypress', status, exitCodes })}) + '\\n');
if (!process.env.PROBARA_RUN_COMMAND.endsWith('tool.cjs')) process.exit(9);
process.exit(${code});`,
      );
      return cli(['run', '--', process.execPath, 'tool.cjs'], { PROBARA_API_TOKEN: undefined });
    };
    const excused = await verdict('excused', [2], 2);
    expect(excused.stderr).toContain('Exit code 0 instead of 2: only quarantined tests failed');
    expect(excused.exitCode).toBe(0);
    expect((await verdict('excused', [2], 1)).exitCode).toBe(1);
    expect((await verdict('blocked', [2], 2)).exitCode).toBe(2);
    const silent = await cli(['run', '--', process.execPath, '-e', 'process.exit(4)']);
    expect(silent.stderr).toContain('nothing told probara which tests failed');
    expect(silent.exitCode).toBe(4);
  });

  it('never excuses a run whose reporter had to send its Snap screenshots and could not', async () => {
    const failed = { client: 'probara-playwright', status: 'snap_failed', exitCodes: [] };
    const excused = { client: 'probara-cypress', status: 'excused', exitCodes: [1] };
    writeFileSync(
      join(dir, 'tool.cjs'),
      `const { appendFileSync, writeFileSync } = require('node:fs');
writeFileSync('a.xml', ${JSON.stringify(ONLY_QUARANTINED)});
for (const verdict of ${JSON.stringify([excused, failed])}) {
  appendFileSync(process.env.PROBARA_RUN_VERDICT_FILE, JSON.stringify(verdict) + '\\n');
}
process.exit(1);`,
    );
    for (const args of [[], ['--junit', 'a.xml']]) {
      const result = await cli(['run', ...args, '--', process.execPath, 'tool.cjs']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        'probara-playwright could not send the Snap screenshots the run needs',
      );
    }
  });

  it('writes a summary of the command and its reports', async () => {
    await run({ 'a.xml': ONLY_QUARANTINED }, 1, ['--junit', '*.xml', '--summary-file', 's.json']);
    expect(JSON.parse(readFileSync(join(dir, 's.json'), 'utf8'))).toMatchObject({
      status: 'completed',
      command: { exitCode: 1 },
      exitCode: 0,
      files: [{ path: 'a.xml', dialect: 'generic', results: 2 }],
      summary: { quarantine: { status: 'excused' } },
    });
  });

  it('does not run a command line that is wrong, and says when the command cannot start', async () => {
    expect((await cli(['run', 'npm', 'test'])).exitCode).toBe(2);
    expect((await cli(['run', '--junit', '*.xml'])).exitCode).toBe(2);
    expect((await cli(['run', '--', 'probara-no-such-command'])).exitCode).toBe(127);
  });

  it('starts the scripts of node_modules/.bin with their arguments whole', async () => {
    const bin = join(dir, 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(dir, 'echo.cjs'),
      "require('node:fs').writeFileSync('args.json', JSON.stringify(process.argv.slice(2))); process.exit(5);",
    );
    writeFileSync(join(bin, 'tool.cmd'), `@"${process.execPath}" "%~dp0\\..\\..\\echo.cjs" %*\r\n`);
    writeFileSync(join(bin, 'tool'), `#!/bin/sh\nexec "${process.execPath}" echo.cjs "$@"\n`);
    chmodSync(join(bin, 'tool'), 0o755);
    const args = ['a b', 'x&y', '100%', 'say "hi"', '(!)', 'back\\slash\\'];
    const result = await cli(['run', '--', './node_modules/.bin/tool', ...args]);
    expect(result.exitCode).toBe(5);
    expect(JSON.parse(readFileSync(join(dir, 'args.json'), 'utf8'))).toEqual(args);
  });
});

describe('a pull request from a fork', () => {
  const FORK = pullRequestJobEnv();
  const both = async () => {
    const files = { 'a.xml': ONLY_QUARANTINED };
    const wrapped = await cli(['run', '--junit', 'a.xml', '--', ...command(files, 1)], FORK);
    const imported = await cli(['import', 'junit', 'a.xml', '--fail-on-failed-tests'], FORK);
    for (const run of [wrapped, imported]) {
      expect(run.stdout + run.stderr).not.toContain(FORK.GITHUB_TOKEN);
    }
    return { wrapped, imported };
  };

  it('reports with the credential Probara gives the job', async () => {
    fake.acceptForks('PRB');
    const { wrapped, imported } = await both();
    expect([wrapped.exitCode, imported.exitCode]).toEqual([0, 0]);
    expect(sent()).toHaveLength(4);
  });

  it('keeps the exit code of the tests when Probara refuses, and says so once', async () => {
    const { wrapped, imported } = await both();
    expect([wrapped.exitCode, imported.exitCode]).toEqual([1, 3]);
    expect(wrapped.stderr.match(/fork/g)).toHaveLength(1 + 1);
    writeFileSync(join(dir, 'a.xml'), report(passing('adds')));
    expect((await cli(['import', 'junit', 'a.xml'], FORK)).exitCode).toBe(0);
  });
});
