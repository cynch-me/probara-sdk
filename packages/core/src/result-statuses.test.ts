import { describe, expect, it } from 'vitest';
import type { ReportRequest, ResultStatusEntry } from './api.js';
import { buildAutomationKey } from './automation-key.js';
import type { Logger } from './logger.js';
import { createReporter, type ReporterOptions } from './reporter.js';
import type { TestResultInput } from './result.js';

const TOKEN = 'probara_live_S3CRETtoken';
const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2W3';
const ENV = {
  PROBARA_API_TOKEN: TOKEN,
  PROBARA_PROJECT: 'SHOP',
  PROBARA_BASE_URL: 'https://app.probara.test',
};

const entry = (
  slug: string,
  outcome: ResultStatusEntry['outcome'],
  { visible = true, builtIn = false } = {},
): ResultStatusEntry => ({ slug, name: slug, outcome, icon: 'x', color: 'red', visible, builtIn });

const CATALOG: ResultStatusEntry[] = [
  entry('passed', 'success', { builtIn: true }),
  entry('failed', 'failure', { builtIn: true }),
  entry('skipped', 'none', { builtIn: true }),
  entry('blocked', 'failure', { builtIn: true }),
  entry('invalid', 'failure', { builtIn: true }),
  entry('known_issue', 'none'),
  entry('timeout', 'failure'),
  entry('verified', 'success'),
  entry('old_status', 'failure', { visible: false }),
];

interface Server {
  /** What the catalog route answers; `CATALOG` by default. */
  catalog?: { status: number; body: unknown };
  /** Titles of the quarantined tests. */
  quarantined?: readonly string[];
  /** The warnings of every report. */
  warnings?: string[];
  /** Refuses the reports. */
  refuses?: boolean;
}

function setup({ server = {}, ...options }: ReporterOptions & { server?: Server } = {}) {
  const calls: string[] = [];
  const reports: ReportRequest[] = [];
  const lines: string[] = [];
  const answer = (status: number, value: unknown) =>
    Promise.resolve(new Response(JSON.stringify(value), { status }));
  const fetchImpl: typeof fetch = (url, init) => {
    const { pathname } = new URL(url instanceof Request ? url.url : url);
    const route = pathname.split('/').at(-1) ?? '';
    calls.push(route);
    if (route === 'result-statuses') {
      const { status, body } = server.catalog ?? { status: 200, body: { items: CATALOG } };
      return answer(status, body);
    }
    if (route === 'ci-policy') {
      const quarantined = (server.quarantined ?? []).map((title, index) => ({
        caseDisplayId: `SHOP-${index + 1}`,
        automationKey: keyOf(title),
        title,
        parameterNames: [],
        parameters: null,
        exceptParameters: [],
        status: 'flaky',
        source: 'automatic',
      }));
      return answer(200, {
        quarantineEnabled: quarantined.length > 0,
        quarantined,
        repeatNewTests: {
          enabled: false,
          failOnFlaky: false,
          steps: [],
          faultyMinTests: 30,
          faultyPercent: 30,
        },
        nextCursor: null,
      });
    }
    if (route === 'attachments:stage') return answer(500, {});
    if (server.refuses === true) {
      return answer(422, { error: { code: 'validation_failed', message: 'No' } });
    }
    const body = JSON.parse(init?.body as string) as ReportRequest;
    reports.push(body);
    return answer(201, {
      upload: null,
      run: { ulid: RUN, displayId: 'R-1', state: 'open' },
      results: body.results.map(() => ({ outcome: 'recorded', caseUlid: RUN, resultUlid: RUN })),
      summary: { recorded: body.results.length, created: 0, unmatched: 0 },
      ...(server.warnings === undefined ? {} : { warnings: server.warnings }),
    });
  };
  const line = (level: string) => (message: string) => {
    lines.push(`${level}: ${message}`);
  };
  const logger: Logger = {
    debug: line('debug'),
    info: line('info'),
    warn: line('warn'),
    error: line('error'),
  };
  const reporter = createReporter({
    git: () => Promise.resolve({}),
    env: ENV,
    fetch: fetchImpl,
    sleep: () => Promise.resolve(),
    logger,
    ...options,
  });
  return {
    reporter,
    reports,
    catalogReads: () => calls.filter((route) => route === 'result-statuses').length,
    entries: () => reports.flatMap((report) => report.results),
    warnings: () => lines.filter((text) => text.startsWith('warn: ')),
  };
}

function test(title: string, overrides: Partial<TestResultInput> = {}): TestResultInput {
  return { identity: { titlePath: [title] }, status: 'failed', ...overrides };
}

function keyOf(title: string): string {
  return buildAutomationKey({ titlePath: [title] });
}

describe('custom result statuses', () => {
  it('sends the slug the mapping gives, reading the catalog once for every report', async () => {
    const { reporter, reports, entries, catalogReads, warnings } = setup({
      statusMapping: { failed: 'known_issue', skipped: 'timeout' },
      chunkSize: 1,
    });
    reporter.addResult(test('a'));
    reporter.addResult(test('b', { status: 'skipped' }));
    reporter.addResult(test('c', { status: 'passed' }));
    const summary = await reporter.complete();

    expect(entries().map(({ status }) => status)).toEqual(['known_issue', 'timeout', 'passed']);
    expect(reports).toHaveLength(3);
    expect(catalogReads()).toBe(1);
    expect(warnings()).toEqual([]);
    expect(summary).toMatchObject({ status: 'completed', recorded: 3 });
  });

  it('never reads the catalog when only built-in statuses are sent', async () => {
    const { reporter, entries, catalogReads } = setup({
      statusMapping: { failed: 'invalid', skipped: 'known_issue' },
    });
    reporter.addResult(test('a'));
    reporter.addResult(test('b', { status: 'passed' }));
    await reporter.complete();

    expect(entries().map(({ status }) => status)).toEqual(['invalid', 'passed']);
    expect(catalogReads()).toBe(0);
  });

  it('maps the native status of the framework before the generic one, in any case', async () => {
    const { reporter, entries } = setup({
      statusMapping: { failed: 'known_issue', timedOut: 'timeout' },
    });
    reporter.addResult(test('a', { nativeStatus: 'timedOut' }));
    reporter.addResult(test('b', { nativeStatus: 'crashed' }));
    reporter.addResult(test('c', { nativeStatus: 'constructor' }));
    await reporter.complete();

    expect(entries().map(({ status }) => status)).toEqual([
      'timeout',
      'known_issue',
      'known_issue',
    ]);
  });

  it('lets the status a test set win over the mapping', async () => {
    const { reporter, entries } = setup({
      statusMapping: { failed: 'blocked', timedOut: 'timeout' },
    });
    reporter.addResult(test('a', { nativeStatus: 'timedOut', ownStatus: 'known_issue' }));
    await reporter.complete();

    expect(entries()[0]?.status).toBe('known_issue');
  });

  it('warns once per unknown slug and sends its tests with their original status', async () => {
    const { reporter, entries, warnings, catalogReads } = setup({
      statusMapping: { failed: 'flaky_env' },
      chunkSize: 1,
    });
    reporter.addResult(test('a', { error: 'Boom', output: 'printed' }));
    reporter.addResult(test('b'));
    reporter.addResult(test('c', { status: 'passed', ownStatus: 'nope' }));
    const summary = await reporter.complete();

    expect(entries().map(({ status }) => status)).toEqual(['failed', 'failed', 'passed']);
    expect(entries()[0]).toMatchObject({ error: { message: 'Boom' }, output: 'printed' });
    const available = 'passed, failed, skipped, blocked, invalid, known_issue, timeout, verified';
    const lines = ['flaky_env', 'nope'].map(
      (slug) =>
        `Unknown result status "${slug}": its results are sent with their original status. Available: ${available}`,
    );
    expect(warnings()).toEqual(lines.map((line) => `warn: ${line}`));
    expect(summary.warnings).toEqual(lines);
    expect(catalogReads()).toBe(1);
  });

  it('sends a hidden status, and shows the warning of the server', async () => {
    const warning = 'The status old_status is hidden';
    const { reporter, entries, warnings } = setup({
      statusMapping: { failed: 'old_status' },
      server: { warnings: [warning] },
    });
    reporter.addResult(test('a'));
    await reporter.complete();

    expect(entries()[0]?.status).toBe('old_status');
    expect(warnings()).toEqual([`warn: Probara warned: ${warning}`]);
  });

  it.each([
    ['refuses', { status: 404, body: { error: { code: 'not_found', message: 'Not here' } } }],
    ['answers something else', { status: 200, body: { nope: true } }],
    ['answers malformed statuses', { status: 200, body: { items: [{ slug: 'known_issue' }] } }],
  ])(
    'warns once and sends the original statuses when Probara %s to list them',
    async (_, catalog) => {
      const { reporter, entries, warnings } = setup({
        statusMapping: { failed: 'known_issue', skipped: 'timeout' },
        chunkSize: 1,
        server: { catalog },
      });
      reporter.addResult(test('a'));
      reporter.addResult(test('b', { status: 'skipped' }));
      const summary = await reporter.complete();

      expect(entries().map(({ status }) => status)).toEqual(['failed', 'skipped']);
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toMatch(
        /^warn: Could not read the result statuses of SHOP, so custom statuses are not sent, and their results keep their original status: /,
      );
      expect(summary.status).toBe('completed');
    },
  );

  it('sends the error and the output of a result by the outcome of its status', async () => {
    const { reporter, entries } = setup();
    const failure = { error: 'Boom', output: 'printed' };
    reporter.addResult(test('a', { ...failure, ownStatus: 'timeout' }));
    reporter.addResult(test('b', { ...failure, ownStatus: 'known_issue' }));
    reporter.addResult(test('c', { ...failure, status: 'passed', ownStatus: 'timeout' }));
    await reporter.complete();

    const [failed, neutral, passed] = entries();
    expect(failed).toMatchObject({ error: { message: 'Boom' }, output: 'printed' });
    expect(neutral).not.toHaveProperty('error');
    expect(neutral).not.toHaveProperty('output');
    expect(neutral?.notes).toBe('Boom');
    expect(passed).toMatchObject({ error: { message: 'Boom' }, output: 'printed' });
  });

  it('lists as failed the tests whose status is a failure, whatever its name', async () => {
    const { reporter } = setup();
    reporter.addResult(test('a', { ownStatus: 'timeout' }));
    reporter.addResult(test('b', { ownStatus: 'known_issue' }));
    reporter.addResult(test('c', { ownStatus: 'invalid' }));
    const summary = await reporter.complete();

    expect(summary.failedTests.map(({ title }) => title)).toEqual(['a', 'c']);
  });

  it('leaves out the results with a filtered slug, without asking for the catalog', async () => {
    const { reporter, entries, catalogReads } = setup({
      statusMapping: { skipped: 'known_issue' },
      statusFilter: ['known_issue'],
    });
    reporter.addResult(test('a', { status: 'skipped' }));
    reporter.addResult(test('b'));
    const summary = await reporter.complete();

    expect(entries().map(({ status }) => status)).toEqual(['failed']);
    expect(summary.filtered).toBe(1);
    expect(catalogReads()).toBe(0);
  });

  it('filters a result again by its original status when its slug is unknown', async () => {
    const { reporter, reports } = setup({
      statusMapping: { skipped: 'nope' },
      statusFilter: ['skipped'],
    });
    reporter.addResult(test('a', { status: 'skipped' }));
    const summary = await reporter.complete();

    expect(reports).toEqual([]);
    expect(summary).toMatchObject({ status: 'empty', filtered: 1, notSent: 0 });
  });

  it('keeps the results that were not sent as the adapter gave them', async () => {
    const { reporter } = setup({
      statusMapping: { timedOut: 'timeout' },
      server: { refuses: true },
    });
    const input = test('a', { nativeStatus: 'timedOut', ownStatus: 'known_issue' });
    reporter.addResult(input);
    await reporter.complete();

    expect(reporter.unsentResults('SHOP')).toEqual([input]);
  });

  describe('quarantine', () => {
    const complete = async (options: ReporterOptions, input = test('a')) => {
      const run = setup({ ...options, server: { quarantined: ['a'] } });
      run.reporter.addResult(input);
      const summary = await run.reporter.complete({ failures: [input], originalExitCode: 1 });
      return { ...run, quarantine: summary.quarantine };
    };

    it('excuses a quarantined failure sent with a status that is a failure', async () => {
      const { quarantine, entries } = await complete({ statusMapping: { failed: 'timeout' } });
      expect(quarantine).toMatchObject({ status: 'excused', exitCode: 0 });
      expect(entries()[0]).toMatchObject({ status: 'timeout', quarantined: true });
    });

    it.each(['known_issue', 'verified'])(
      'keeps the exit code of a quarantined failure sent as %s, which is no failure',
      async (status) => {
        const { quarantine, entries } = await complete({ statusMapping: { failed: status } });
        expect(quarantine).toMatchObject({ status: 'blocked', originalExitCode: 1, exitCode: 1 });
        expect(entries()[0]).not.toHaveProperty('quarantined');
      },
    );

    it('keeps blocking on a failure that is not quarantined, whatever status the test set', async () => {
      const { quarantine } = await complete({}, test('b', { ownStatus: 'verified' }));
      expect(quarantine).toMatchObject({ exitCode: 1 });
      expect(quarantine?.status).not.toBe('excused');
    });
  });
});
