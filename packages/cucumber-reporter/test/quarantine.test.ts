/**
 * The exit code of the real `cucumber-js` with quarantined scenarios and repeated new ones, against a
 * fake Probara: 0 only when nothing but them failed, and Probara recorded it.
 */
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createWorkspace,
  probaraEnv,
  TOKEN,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const FORMAT = ['--format', '@probara/cucumber-reporter'];

const STEPS = `const { Given, BeforeAll, AfterAll } = require('@cucumber/cucumber');
let runs = 0;
Given('it passes', function () {});
Given('it fails', function () { throw new Error('broken'); });
Given('it is skipped', function () { return 'skipped'; });
Given('it fails the second time', function () { runs += 1; if (runs === 2) throw new Error('flaky'); });
if (process.env.HOOK === 'before') BeforeAll(function () { throw new Error('no database'); });
if (process.env.HOOK === 'after') AfterAll(function () { throw new Error('no database'); });
`;

const scenario = (name: string, ...steps: string[]) =>
  `  Scenario: ${name}\n${steps.map((step) => `    Given ${step}\n`).join('')}`;
const QUARANTINED = scenario('is quarantined', 'it fails');

describe('quarantine and repeats in cucumber-js', { timeout: 120_000 }, () => {
  let fake: FakeProbara;
  let workspace: Workspace;

  beforeAll(async () => {
    workspace = await createWorkspace({
      'steps/steps.cjs': STEPS,
      'bad-formatter.cjs': `const { Formatter } = require('@cucumber/cucumber');
module.exports = class extends Formatter { finished() { return new Promise((_, fail) => setTimeout(fail, 300, new Error('formatter broke'))); } };`,
      'quarantined.feature': `Feature: Cart\n${QUARANTINED}${scenario('passes', 'it passes')}${scenario('skips itself', 'it is skipped')}`,
      'another.feature': `Feature: Other\n${scenario('is broken', 'it fails')}`,
      'undefined.feature': `Feature: Other\n${scenario('is not written', 'nobody defined this')}`,
      'syntax.feature': 'Feature: Broken\n  Scenario: x\n    Given it passes\n    Nonsense\n',
      'linked.feature': `Feature: Linked\n  @probara:SHOP-1\n${scenario('has results', 'it passes')}  @probara:SHOP-9\n${scenario('has none', 'it passes')}  @probara_no_repeat\n${scenario('opts out', 'it passes')}`,
      'new.feature': `Feature: New\n${scenario('is flaky', 'it fails the second time')}${scenario('is known', 'it passes')}`,
    });
  });

  beforeEach(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    fake.setStability('SHOP', {
      quarantineEnabled: true,
      quarantined: [
        {
          caseDisplayId: 'SHOP-7',
          automationKey: 'quarantined.feature > Cart > is quarantined',
          title: 'is quarantined',
          parameters: null,
          status: 'flaky',
          source: 'automatic',
        },
      ],
    });
  });

  afterEach(() => fake.close());
  afterAll(() => workspace.remove());

  const run = (args: string[], env: Record<string, string> = {}): Promise<CommandRun> =>
    workspace.cucumber(['--require', 'steps/*.cjs', ...FORMAT, ...args], {
      ...probaraEnv(fake.baseUrl),
      ...env,
    });

  it('exits 0 when only a quarantined scenario failed, with every attempt reported', async () => {
    const result = await run(['--retry', '1', 'quarantined.feature']);

    expect(result.stderr).toContain('Exit code 0 instead of 1: only quarantined tests failed');
    expect(result.exitCode).toBe(0);
    const reports = fake.reports();
    expect(
      reports
        .flatMap((report) => report.results)
        .map(({ status, attempt, quarantined }) => [status, attempt, quarantined]),
    ).toEqual([
      ['failed', 1, true],
      ['failed', 2, true],
      ['passed', 1, undefined],
      ['skipped', 1, undefined],
    ]);
    expect(reports.at(-1)?.upload).toMatchObject({
      framework: expect.stringMatching(/^cucumber-js 13\./) as string,
      finished: true,
      originalExitCode: 1,
      exitCode: 0,
    });
  });

  it.each<[string, string, string[], Record<string, string>?]>([
    ['another scenario failed', 'is broken', ['quarantined.feature', 'another.feature']],
    ['a scenario that is not quarantined failed', '', ['another.feature']],
    ['a step is not defined', 'Has a step', ['quarantined.feature', 'undefined.feature']],
    ['a feature does not parse', '', ['quarantined.feature', 'syntax.feature']],
    ['a BeforeAll hook failed', '', ['quarantined.feature'], { HOOK: 'before' }],
    ['an AfterAll hook failed', 'AfterAll hook failed', ['quarantined.feature'], { HOOK: 'after' }],
    [
      '--fail-fast left scenarios out',
      'did not run (--fail-fast)',
      ['--fail-fast', 'quarantined.feature'],
    ],
    ['--exit ends the process', 'cucumber-js --exit', ['--exit', 'quarantined.feature']],
    [
      'another formatter broke',
      'Cucumber exits 1 all the same',
      ['--format', './bad-formatter.cjs:out.txt', 'quarantined.feature'],
    ],
    ['quarantine is off', '', ['quarantined.feature'], { PROBARA_QUARANTINE: '0' }],
    [
      'it is a dry run',
      'dry run: the exit code stays 1 and would be 0',
      ['quarantined.feature'],
      { PROBARA_QUARANTINE: 'dry-run' },
    ],
    [
      'Probara cannot be reached',
      'Quarantine was not applied',
      ['quarantined.feature'],
      { PROBARA_BASE_URL: 'http://127.0.0.1:9', PROBARA_MAX_RETRIES: '0' },
    ],
  ])('keeps the exit code when %s', async (_name, says, args, env) => {
    const result = await run(args, env);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stderr).toContain(says);
  });

  it('takes a scenario linked to a case that never ran for a new one, and repeats none that opts out', async () => {
    fake.setStability('SHOP', {
      repeatNewTests: { enabled: true, steps: [{ underMs: 10_000, repeats: 1 }] },
      knownTests: [{ caseDisplayId: 'SHOP-1', automationKey: null }],
    });
    const result = await run(['--plugin', '@probara/cucumber-reporter/plugin', 'linked.feature']);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).not.toContain('ignored the @probara tag');
    expect(
      fake
        .reports()
        .flatMap((report) => report.results)
        .map(({ automationKey, attempt, repeat }) => [
          automationKey?.split(' > ').at(-1),
          attempt,
          repeat,
        ]),
    ).toEqual([
      ['has results', 1, undefined],
      ['has none', 1, 'new_test'],
      ['has none', 2, 'new_test'],
      ['opts out', 1, undefined],
    ]);
  });

  it('repeats a new scenario, which passes when one attempt passed', async () => {
    const repeatNewTests = {
      enabled: true,
      failOnFlaky: false,
      steps: [
        { underMs: 5000, repeats: 10 },
        { underMs: 10_000, repeats: 2 },
      ],
      faultyMinTests: 5,
      faultyPercent: 30,
    };
    const knownTests = [{ caseDisplayId: 'SHOP-1', automationKey: 'new.feature > New > is known' }];
    fake.setStability('SHOP', { repeatNewTests, knownTests });
    const args = ['--plugin', '@probara/cucumber-reporter/plugin', 'new.feature'];

    const result = await run(args);
    expect(
      fake
        .reports()
        .flatMap((report) => report.results)
        .map(({ automationKey, status, attempt, repeat }) => [
          automationKey?.split(' > ').at(-1),
          status,
          attempt,
          repeat,
        ]),
    ).toEqual([
      ['is flaky', 'passed', 1, 'new_test'],
      ['is flaky', 'failed', 2, 'new_test'],
      ['is flaky', 'passed', 3, 'new_test'],
      ['is known', 'passed', 1, undefined],
    ]);
    expect(result.stderr).toContain('every new test passed when repeated');
    expect(result.exitCode).toBe(0);

    fake.setStability('SHOP', {
      repeatNewTests: { ...repeatNewTests, failOnFlaky: true },
      knownTests,
    });
    expect((await run(args)).exitCode).toBe(1);
    fake.setStability('SHOP', {
      repeatNewTests: { ...repeatNewTests, faultyMinTests: 0 },
      knownTests,
    });
    // Half of the scenarios look new: the list is not trusted, and the scenario runs once.
    expect((await run(args)).exitCode).toBe(0);
  });
});
