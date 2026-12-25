import { describe, expect, it } from 'vitest';
import type { QuarantinedTest, ReportRequest, StabilityPolicyPage } from './api.js';
import { resolveConfig } from './config.js';
import { createReporter, previewQuarantine, type ReporterOptions } from './reporter.js';
import type { RunOutcome } from './quarantine.js';
import type { TestResultInput } from './result.js';

const ENV = {
  PROBARA_API_TOKEN: 'probara_live_S3CRET',
  PROBARA_PROJECT: 'SHOP',
  PROBARA_BASE_URL: 'https://app.probara.test',
};
const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2W3';

/** The file of the tests from the root of the repository: they run in this package. */
const FILE = 'packages/core/cart.test.ts';
const failed = (title: string, extra: Partial<TestResultInput> = {}): TestResultInput => ({
  identity: { file: 'cart.test.ts', titlePath: ['Cart', title] },
  status: 'failed',
  error: { message: `${title} failed` },
  ...extra,
});
const test = (title: string, extra: Partial<QuarantinedTest> = {}): QuarantinedTest => ({
  caseDisplayId: 'SHOP-1',
  automationKey: `cart.test.ts > Cart > ${title}`,
  title,
  parameterNames: [],
  parameters: null,
  exceptParameters: [],
  status: 'flaky',
  source: 'automatic',
  ...extra,
});

interface Server {
  quarantined?: QuarantinedTest[];
  enabled?: boolean;
  /** Tests per page of the policy. */
  pageSize?: number;
  /** The status every policy request gets. */
  policyStatus?: number;
  /** Whether nothing answers at all. */
  offline?: boolean;
  /** The reports (1-based) that fail. */
  failReports?: number[];
  /** Keys the server matches to no case. */
  unmatched?: string[];
  /** The cases of the run, by key: a page each. Without them, they cannot be read. */
  cases?: Record<string, string>;
}

async function run(
  results: TestResultInput[],
  outcome: RunOutcome | undefined,
  server: Server = {},
  options: ReporterOptions = {},
) {
  const reports: ReportRequest[] = [];
  const policies: Record<string, unknown>[] = [];
  const lines: string[] = [];
  const reads: string[] = [];
  let sent = 0;
  const { quarantined = [], pageSize = 100 } = server;
  const answer = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  const log = (level: string) => (message: string) => {
    if (level !== 'debug') lines.push(`${level}: ${message}`);
  };
  const reporter = createReporter({
    env: ENV,
    git: () => Promise.resolve({}),
    maxRetries: 0,
    sleep: () => Promise.resolve(),
    logger: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
    fetch: (url, init) => {
      if (server.offline === true) return Promise.reject(new TypeError('fetch failed'));
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/case-keys')) {
        reads.push(pathname);
        const cases = Object.entries(server.cases ?? {});
        if (cases.length === 0) return answer(403, {});
        const page = Number(searchParams.get('cursor') ?? 0);
        const [automationKey, caseDisplayId] = cases[page] ?? [];
        return answer(200, {
          items: [{ caseDisplayId, automationKey, parameters: [] }],
          nextCursor: page + 1 < cases.length ? String(page + 1) : null,
        });
      }
      const body = JSON.parse(init?.body as string) as Record<string, unknown>;
      if ((url as string).endsWith('/stability/ci-policy')) {
        policies.push(body);
        if (server.policyStatus !== undefined) {
          return answer(server.policyStatus, {
            error: { code: 'forbidden', message: 'No access' },
          });
        }
        const start = body.cursor === undefined ? 0 : Number(body.cursor);
        const page: StabilityPolicyPage = {
          quarantineEnabled: server.enabled ?? true,
          quarantined: quarantined.slice(start, start + pageSize),
          repeatNewTests: {
            enabled: false,
            failOnFlaky: false,
            steps: [],
            faultyMinTests: 30,
            faultyPercent: 30,
          },
          nextCursor: start + pageSize < quarantined.length ? String(start + pageSize) : null,
        };
        return answer(200, page);
      }
      sent += 1;
      if (server.failReports?.includes(sent) === true) return answer(500, {});
      const report = body as unknown as ReportRequest;
      reports.push(report);
      return answer(201, {
        run: { ulid: RUN, displayId: 'R-1', state: 'open' },
        upload: null,
        results: report.results.map((entry) =>
          server.unmatched?.includes(entry.automationKey ?? '') === true
            ? { outcome: 'unmatched', reason: 'case_not_found' }
            : { outcome: 'recorded', caseUlid: RUN, resultUlid: RUN },
        ),
        summary: { recorded: report.results.length, created: 0, unmatched: 0 },
      });
    },
    ...options,
  });
  for (const result of results) reporter.addResult(result);
  const summary = await reporter.complete(outcome);
  return {
    quarantine: summary.quarantine,
    failedTests: summary.failedTests,
    reads,
    reports,
    policies,
    lines,
    entries: reports.flatMap((r) => r.results),
  };
}

const one = failed('pays');

describe('quarantine', () => {
  it('excuses a run whose only failure is quarantined, once Probara recorded it', async () => {
    const { quarantine, reports, lines, entries } = await run(
      [one, failed('adds', { status: 'passed' })],
      { failures: [one], originalExitCode: 1 },
      { quarantined: [test('pays')] },
    );
    expect(quarantine).toEqual({
      status: 'excused',
      quarantined: [
        {
          title: 'Cart > pays',
          file: FILE,
          automationKey: 'cart.test.ts > Cart > pays',
          caseDisplayId: 'SHOP-1',
          status: 'flaky',
          source: 'automatic',
          url: 'https://app.probara.test/projects/SHOP?case=SHOP-1',
          error: 'pays failed',
        },
      ],
      blocking: [],
      flakyNewTests: [],
      otherFailures: [],
      originalExitCode: 1,
      exitCode: 0,
    });
    expect(entries.map((entry) => [entry.status, entry.quarantined])).toEqual([
      ['failed', true],
      ['passed', undefined],
    ]);
    // How the run ended is said last, once its failures are recorded: only then does it close.
    expect(
      reports.map(({ results, upload, options }) => [
        results.length,
        upload?.finished,
        upload?.originalExitCode,
        upload?.exitCode,
        options?.close,
      ]),
    ).toEqual([
      [2, false, undefined, undefined, false],
      [0, true, 1, 0, true],
    ]);
    expect(lines).toContain(
      'info:   - Cart > pays (SHOP-1): flaky, quarantined automatically, https://app.probara.test/projects/SHOP?case=SHOP-1',
    );
    expect(lines.at(-1)).toBe('info: Exit code 0 instead of 1: only quarantined tests failed');
  });

  it('blocks when another test failed too', async () => {
    const other = failed('ships');
    const { quarantine, reports, entries, lines } = await run(
      [one, other],
      { failures: [one, other], originalExitCode: 1 },
      { quarantined: [test('pays')] },
    );
    expect(quarantine).toMatchObject({
      status: 'blocked',
      quarantined: [{ title: 'Cart > pays' }],
      blocking: [{ title: 'Cart > ships', error: 'ships failed' }],
      exitCode: 1,
    });
    expect(entries.map((entry) => entry.quarantined)).toEqual([true, undefined]);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.upload).toMatchObject({ finished: true, originalExitCode: 1, exitCode: 1 });
    expect(lines).toContain('info:   - Cart > ships');
  });

  it('never sends the API token a test printed', async () => {
    const leaky = failed('pays', { output: `Authorization: Bearer ${ENV.PROBARA_API_TOKEN}\n` });
    const { entries } = await run([leaky], { failures: [leaky], originalExitCode: 1 });
    expect(entries[0]?.output).toMatch(/^Authorization: Bearer /);
    expect(entries[0]?.output).not.toContain('S3CRET');
  });

  it('blocks on anything else that failed, and on an exit code nothing explains', async () => {
    const server = { quarantined: [test('pays')] };
    const hook = await run([one], { failures: [one], otherFailures: ['global teardown'] }, server);
    expect(hook.quarantine).toMatchObject({
      status: 'blocked',
      otherFailures: ['global teardown'],
    });
    const unexplained = await run([], { failures: [], originalExitCode: 2 }, server);
    expect(unexplained.quarantine).toMatchObject({ status: 'blocked', exitCode: 2 });
  });

  it('keeps the exit code, and says why, when the adapter cannot change it', async () => {
    const outcome = { failures: [one], exitCodeFixed: 'only the wrapper can change it' };
    const server = { quarantined: [test('pays')] };
    const { quarantine, reports, lines } = await run([one], outcome, server);
    expect(quarantine).toMatchObject({ status: 'blocked', wouldExcuse: true, exitCode: 1 });
    expect(reports.at(-1)?.upload).toMatchObject({ originalExitCode: 1, exitCode: 1 });
    expect(lines.at(-1)).toBe('warn: The exit code stays 1: only the wrapper can change it');

    const other = failed('ships');
    const both = await run([one, other], { ...outcome, failures: [one, other] }, server);
    expect(both.quarantine).toMatchObject({ status: 'blocked' });
    expect(both.quarantine?.reason).toBeUndefined();
  });

  it('says nothing of a run that passed', async () => {
    const { quarantine, policies } = await run([failed('pays', { status: 'passed' })], {
      failures: [],
      originalExitCode: 0,
    });
    expect(quarantine).toBeUndefined();
    expect(policies).toEqual([]);
  });

  it('reads every page, for the place the results belong to', async () => {
    const { quarantine, policies } = await run(
      [one],
      { failures: [one] },
      { quarantined: [test('a'), test('b'), test('pays')], pageSize: 1 },
      {
        variant: 'linux',
        run: { environment: 'Staging', configurations: [{ group: 'Browser', name: 'Chrome' }] },
      },
    );
    expect(quarantine?.status).toBe('excused');
    const where = {
      environment: 'Staging',
      variant: 'linux',
      configurations: [{ group: 'Browser', name: 'Chrome' }],
    };
    expect(policies).toEqual([where, { ...where, cursor: '1' }, { ...where, cursor: '2' }]);
  });

  it('names the repository the results come from, when it is known', async () => {
    const outcome = { failures: [one] };
    const repositoryOf = async (options: ReporterOptions) => {
      const { policies, reports } = await run([one], outcome, {}, options);
      expect(reports.at(-1)?.upload?.repository).toBe(policies[0]?.repository);
      return policies.map(({ repository }) => repository);
    };
    const git = () => Promise.resolve({ repository: 'acme/shop' });
    expect(await repositoryOf({ source: { repository: 'acme/web' }, git })).toEqual(['acme/web']);
    expect(await repositoryOf({ git })).toEqual(['acme/shop']);
    expect(await repositoryOf({ source: false, git })).toEqual([undefined]);
    expect((await run([one], outcome)).policies).toEqual([{}]);
  });

  describe('asks where the results belong', () => {
    const ENVIRONMENT = '01J8Z0000000000000000000E1';
    const CONFIGURATION = '01J8Z0000000000000000000C1';
    const OTHER_RUN = '01J8Z0000000000000000000R2';
    const asked = async (options: ReporterOptions, results = [one]) =>
      (await run(results, { failures: results }, {}, options)).policies;

    it('by ULID, when the new run is described by ULID', async () => {
      expect(
        await asked({ run: { environmentId: ENVIRONMENT, configurationUlids: [CONFIGURATION] } }),
      ).toEqual([{ environmentId: ENVIRONMENT, configurationUlids: [CONFIGURATION] }]);
    });

    it('by the run, when it is reused: its own environment and configurations count', async () => {
      const options = { variant: 'linux', run: { ulid: OTHER_RUN, environment: 'Staging' } };
      expect(await asked(options)).toEqual([{ runUlid: OTHER_RUN, variant: 'linux' }]);
    });

    it('for each project by its own run', async () => {
      const inOther = failed('other', { caseDisplayId: 'PAY-1' });
      const policies = await asked(
        {
          projects: ['PAY'],
          run: { environment: 'Staging', milestone: 'M-1', ulids: { PAY: OTHER_RUN } },
        },
        [one, inOther],
      );
      expect(policies).toEqual([{ environment: 'Staging' }, { runUlid: OTHER_RUN }]);
    });
  });

  describe('matching', () => {
    const statusOf = async (result: TestResultInput, quarantined: QuarantinedTest[]) =>
      (await run([result], { failures: [result] }, { quarantined })).quarantine?.status;

    it('goes by the case of a linked test, whatever its key', async () => {
      const linked = failed('renamed', { caseDisplayId: 'shop-1' });
      expect(await statusOf(linked, [test('pays')])).toBe('excused');
      expect(await statusOf(failed('pays', { caseDisplayId: 'SHOP-2' }), [test('pays')])).toBe(
        'blocked',
      );
    });

    it('needs the parameters the policy names, whatever context the reporter adds', async () => {
      const withLocale = (locale: string) =>
        failed('pays', {
          identity: {
            file: 'cart.test.ts',
            titlePath: ['Cart', 'pays'],
            parameters: { project: 'chromium' },
          },
          parameters: { locale },
        });
      const spanish = [test('pays', { parameterNames: ['locale'], parameters: { locale: 'es' } })];
      expect(await statusOf(withLocale('es'), spanish)).toBe('excused');
      expect(await statusOf(withLocale('en'), spanish)).toBe('blocked');
    });

    it.each<[string, Partial<QuarantinedTest>, Record<string, string> | undefined, string]>([
      ['no parameters, against {}', { parameters: {} }, undefined, 'excused'],
      [
        'no parameters, against a combination',
        { parameters: { browser: 'chrome' } },
        undefined,
        'blocked',
      ],
      ['a combination, against {}', { parameters: {} }, { browser: 'chrome' }, 'blocked'],
      [
        'a wider combination, against a part of it',
        { parameters: { browser: 'chrome' } },
        { browser: 'chrome', locale: 'en' },
        'blocked',
      ],
      [
        'a part, against a wider combination',
        { parameters: { browser: 'chrome', locale: 'en' } },
        { browser: 'chrome' },
        'blocked',
      ],
      [
        'the same combination',
        { parameters: { locale: 'en', browser: 'chrome' } },
        { browser: 'chrome', locale: 'en' },
        'excused',
      ],
      [
        'the same combination, and a parameter that is not declared',
        { parameters: { browser: 'chrome' } },
        { browser: 'chrome', shard: '3' },
        'excused',
      ],
      [
        'any combination, against every one',
        { parameters: null },
        { browser: 'chrome' },
        'excused',
      ],
      [
        'an exception of every one',
        { parameters: null, exceptParameters: [{ browser: 'safari', locale: 'en' }] },
        { browser: 'safari', locale: 'en', shard: '3' },
        'blocked',
      ],
      [
        'not quite the exception',
        { parameters: null, exceptParameters: [{ browser: 'safari', locale: 'en' }] },
        { browser: 'safari', locale: 'es' },
        'excused',
      ],
      [
        'no parameters, when {} is the exception',
        { parameters: null, exceptParameters: [{}] },
        undefined,
        'blocked',
      ],
      [
        'a parameter with the name of a property of every object',
        { parameterNames: ['constructor'], parameters: {} },
        undefined,
        'excused',
      ],
    ])('takes parameters exactly: %s', async (_name, item, parameters, status) => {
      const result = failed('pays', parameters === undefined ? {} : { parameters });
      expect(
        await statusOf(result, [test('pays', { parameterNames: ['browser', 'locale'], ...item })]),
      ).toBe(status);
    });

    it('blocks what one entry excepts, whatever another one of the case says', async () => {
      const result = failed('pays', { parameters: { browser: 'safari' } });
      const of = (extra: Partial<QuarantinedTest>) =>
        test('pays', { parameterNames: ['browser'], ...extra });
      const excepts = of({ exceptParameters: [{ browser: 'safari' }] });
      expect(await statusOf(result, [excepts, of({ parameters: { browser: 'safari' } })])).toBe(
        'blocked',
      );
      expect(await statusOf(result, [of({ parameters: { browser: 'safari' } }), excepts])).toBe(
        'blocked',
      );
    });

    it('excuses nothing with a policy that does not say what tells combinations apart', async () => {
      for (const missing of ['parameterNames', 'exceptParameters']) {
        const item = { ...test('pays'), [missing]: undefined };
        expect(await statusOf(failed('pays'), [item])).toBe('unavailable');
      }
    });

    it('needs every case of a test linked to several', async () => {
      const linked = failed('pays', { caseDisplayIds: ['SHOP-1', 'SHOP-2'] });
      const first = test('pays');
      expect(await statusOf(linked, [first])).toBe('blocked');
      expect(await statusOf(linked, [first, test('x', { caseDisplayId: 'SHOP-2' })])).toBe(
        'excused',
      );
    });
  });

  describe('keeps the exit code when in doubt', () => {
    const outcome = { failures: [one], originalExitCode: 3 };
    const quarantined = [test('pays')];

    it.each([
      ['Probara refuses the token', { policyStatus: 403 }, /No access/],
      ['Probara does not answer', { offline: true }, /Could not send the stability policy request/],
    ])('%s', async (_name, server, reason) => {
      const { quarantine, lines } = await run([one], outcome, server);
      expect(quarantine).toMatchObject({ status: 'unavailable', exitCode: 3 });
      expect(quarantine?.reason).toMatch(reason);
      const warnings = lines.filter((line) => line.startsWith('warn: Quarantine was not applied'));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/The exit code stays 3$/);
    });

    it('the results did not reach Probara', async () => {
      const { quarantine, lines } = await run([one], outcome, { quarantined, failReports: [1] });
      expect(quarantine).toMatchObject({ status: 'blocked', exitCode: 3 });
      expect(lines.at(-1)).toBe('warn: The exit code stays 3: the results did not reach Probara');
    });

    it('Probara did not hear how the run ended', async () => {
      const { quarantine } = await run([one], outcome, { quarantined, failReports: [2] });
      expect(quarantine).toMatchObject({
        status: 'blocked',
        reason: 'Probara did not record how the run ended',
      });
    });

    it('Probara did not record the failure itself', async () => {
      const unmatched = await run([one], outcome, {
        quarantined,
        unmatched: ['cart.test.ts > Cart > pays'],
      });
      expect(unmatched.quarantine).toMatchObject({
        status: 'blocked',
        reason: 'Probara did not record the failure of "Cart > pays"',
      });
      expect(unmatched.reports.at(-1)?.upload).toMatchObject({ finished: true, exitCode: 3 });
      const hidden = await run([one], outcome, { quarantined }, { statusFilter: ['failed'] });
      expect(hidden.quarantine?.status).toBe('blocked');
      const mapped = await run(
        [one],
        outcome,
        { quarantined },
        { statusMapping: { failed: 'passed' } },
      );
      expect(mapped.quarantine?.status).toBe('blocked');
    });
  });

  it('is off for a project that does not use it, and for a run that turned it off', async () => {
    const server = { quarantined: [test('pays')] };
    const project = await run([one], { failures: [one] }, { ...server, enabled: false });
    expect(project.quarantine).toMatchObject({ status: 'off', exitCode: 1 });
    expect(project.entries[0]).not.toHaveProperty('quarantined');
    for (const options of [{ quarantine: false }, { env: { ...ENV, PROBARA_QUARANTINE: '0' } }]) {
      const off = await run([one], { failures: [one] }, server, options);
      expect(off.quarantine?.status).toBe('off');
      expect(off.policies).toEqual([]);
    }
  });

  it('only says what it would do in a dry run', async () => {
    const { quarantine, entries, lines } = await run(
      [one],
      { failures: [one], originalExitCode: 1 },
      { quarantined: [test('pays', { source: 'override', status: 'broken' })] },
      { env: { ...ENV, PROBARA_QUARANTINE: 'dry-run' } },
    );
    expect(quarantine).toMatchObject({ status: 'dry_run', wouldExcuse: true, exitCode: 1 });
    expect(entries[0]).not.toHaveProperty('quarantined');
    expect(lines).toContain(
      'info:   - Cart > pays (SHOP-1): broken, quarantined by hand, https://app.probara.test/projects/SHOP?case=SHOP-1',
    );
    expect(lines.at(-1)).toBe('info: Quarantine dry run: the exit code stays 1 and would be 0');
  });

  it('excuses a new test that passed when repeated, with quarantine or without it', async () => {
    const fresh = failed('ships', { attempt: 1, repeat: 'new_test' });
    const passed = failed('ships', { attempt: 2, repeat: 'new_test', status: 'passed' });
    for (const options of [{}, { quarantine: false }]) {
      const { quarantine, policies, lines } = await run(
        [fresh, passed],
        { failures: [], flakyNewTests: [fresh], originalExitCode: 1 },
        {},
        options,
      );
      expect(quarantine).toMatchObject({
        status: 'excused',
        flakyNewTests: [{ title: 'Cart > ships' }],
        exitCode: 0,
      });
      expect(policies.length).toBeLessThanOrEqual(1);
      expect(lines.at(-1)).toBe(
        'info: Exit code 0 instead of 1: every new test passed when repeated',
      );
    }
    const other = await run(
      [fresh, passed, one],
      { failures: [one], flakyNewTests: [fresh] },
      { enabled: false },
    );
    expect(other.quarantine).toMatchObject({ status: 'off', exitCode: 1 });
  });

  it('refuses a value it does not know', async () => {
    const { lines } = await run([], { failures: [] }, {}, { quarantine: 'maybe' as never });
    expect(lines).toEqual([
      "error: Probara reporting is off: quarantine must be true, false or 'dry-run'",
    ]);
  });
});

describe('the failed tests of the summary', () => {
  const key = (title: string) => `cart.test.ts > Cart > ${title}`;
  const link = (id: string) => `https://app.probara.test/projects/SHOP?case=${id}`;
  const other = failed('ships', { line: 12 });
  const linked = failed('refunds', { caseDisplayId: 'SHOP-9' });

  it('has the case of each one Probara recorded, and its link', async () => {
    const { failedTests, quarantine, reads } = await run(
      [one, other, linked, failed('adds', { status: 'passed' })],
      { failures: [one, other, linked] },
      {
        quarantined: [test('pays')],
        cases: { [key('adds')]: 'SHOP-3', [key('ships')]: 'SHOP-4', [key('last')]: 'SHOP-5' },
      },
      { linkFailedTests: true },
    );
    const ships = {
      title: 'Cart > ships',
      file: FILE,
      line: 12,
      automationKey: key('ships'),
      caseDisplayId: 'SHOP-4',
      url: link('SHOP-4'),
      error: 'ships failed',
    };
    expect(failedTests).toEqual([
      {
        title: 'Cart > pays',
        file: FILE,
        automationKey: key('pays'),
        caseDisplayId: 'SHOP-1',
        url: link('SHOP-1'),
        error: 'pays failed',
        quarantined: true,
      },
      { ...ships, quarantined: false },
      expect.objectContaining({
        title: 'Cart > refunds',
        caseDisplayId: 'SHOP-9',
        url: link('SHOP-9'),
        quarantined: false,
      }),
    ]);
    expect(quarantine?.blocking).toEqual([
      ships,
      expect.objectContaining({ caseDisplayId: 'SHOP-9', url: link('SHOP-9') }),
    ]);
    // It stops at the page that has the last one missing.
    expect(reads).toHaveLength(2);
  });

  it('asks for the cases only when told to, and only when one is missing', async () => {
    const cases = { [key('ships')]: 'SHOP-4' };
    const untold = await run([other], undefined, { cases });
    expect(untold.reads).toEqual([]);
    expect(untold.failedTests).toEqual([
      {
        title: 'Cart > ships',
        file: FILE,
        line: 12,
        automationKey: key('ships'),
        error: 'ships failed',
        quarantined: false,
      },
    ]);
    const none = await run([linked], undefined, { cases }, { linkFailedTests: true });
    expect(none.reads).toEqual([]);
    expect(none.failedTests).toMatchObject([{ caseDisplayId: 'SHOP-9' }]);
  });

  it('goes by how each test ended', async () => {
    const first = failed('pays', { attempt: 1 });
    const second = failed('pays', { attempt: 2, status: 'passed' });
    expect((await run([first, second], undefined)).failedTests).toEqual([]);
    expect((await run([second, first], undefined)).failedTests).toHaveLength(1);
    const repeats = [
      failed('pays', { attempt: 1, repeat: 'new_test', status: 'passed' }),
      failed('pays', { attempt: 2, repeat: 'new_test' }),
    ];
    const [, flaky] = repeats;
    if (flaky === undefined) throw new Error('unreachable');
    const passing = await run(repeats, { failures: [], flakyNewTests: [flaky] });
    expect(passing.failedTests).toEqual([]);
    const strict = await run(repeats.toReversed(), { failures: [flaky] });
    expect(strict.failedTests).toHaveLength(1);
  });

  it('leaves out what Probara did not record, and does without a case it cannot read', async () => {
    const server = { unmatched: [key('pays')] };
    const { failedTests, lines } = await run([one, other], undefined, server, {
      linkFailedTests: true,
    });
    expect(failedTests).toEqual([
      {
        title: 'Cart > ships',
        file: FILE,
        line: 12,
        automationKey: key('ships'),
        error: 'ships failed',
        quarantined: false,
      },
    ]);
    expect(lines.filter((line) => line.startsWith('warn') || line.startsWith('error'))).toEqual([
      expect.stringContaining('was not recorded (case_not_found)'),
    ]);
  });
});

describe('previewQuarantine', () => {
  const preview = async (
    quarantine: ReporterOptions['quarantine'],
    status = 200,
    extra: Partial<QuarantinedTest> = {},
  ) => {
    const urls: string[] = [];
    const lines: string[] = [];
    const log = (message: string) => {
      lines.push(message);
    };
    const resolution = resolveConfig(quarantine === undefined ? {} : { quarantine }, ENV);
    if (!resolution.ok) throw new Error('the configuration is valid');
    const summary = await previewQuarantine(
      resolution.config,
      { failures: [one], originalExitCode: 3 },
      {
        sleep: () => Promise.resolve(),
        logger: { debug: () => undefined, info: log, warn: log, error: log },
        fetch: (url) => {
          urls.push(url as string);
          const page = {
            quarantineEnabled: true,
            quarantined: [test('pays', extra)],
            repeatNewTests: {
              enabled: false,
              failOnFlaky: false,
              steps: [],
              faultyMinTests: 30,
              faultyPercent: 30,
            },
            nextCursor: null,
          };
          return Promise.resolve(new Response(JSON.stringify(page), { status }));
        },
      },
    );
    return { summary, urls, lines };
  };

  it('reads the policy, decides, and sends nothing', async () => {
    const { summary, urls, lines } = await preview(undefined);
    expect(summary).toMatchObject({ status: 'excused', originalExitCode: 3, exitCode: 0 });
    expect(urls).toEqual(['https://app.probara.test/api/v1/projects/SHOP/stability/ci-policy']);
    expect(lines.at(-1)).toBe('Exit code 0 instead of 3: only quarantined tests failed');
    expect((await preview('dry-run')).summary).toMatchObject({
      status: 'dry_run',
      wouldExcuse: true,
      exitCode: 3,
    });
  });

  it('has the case of a failure the policy knows, although it is not excused', async () => {
    const { summary } = await preview(undefined, 200, { parameters: { browser: 'webkit' } });
    expect(summary).toMatchObject({
      status: 'blocked',
      blocking: [
        { caseDisplayId: 'SHOP-1', url: 'https://app.probara.test/projects/SHOP?case=SHOP-1' },
      ],
    });
  });

  it('asks nothing when quarantine is off, and says when Probara refused', async () => {
    expect(await preview(false)).toMatchObject({ summary: { status: 'off' }, urls: [] });
    expect((await preview(undefined, 403)).summary?.status).toBe('unavailable');
  });
});
