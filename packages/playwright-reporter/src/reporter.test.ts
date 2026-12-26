import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '@probara/core';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeConfig, fakeResult, fakeTest } from '../test/support/playwright-fakes.js';
import ProbaraPlaywrightReporter, { type ProbaraPlaywrightOptions } from './index.js';
import { VERSION } from './version.js';

const TOKEN = 'prb_test_T0KEN_must_never_leak_42';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A metadata attachment, as `probara.*` makes it in the worker. */
function metadata(message: unknown) {
  return {
    name: '_probara',
    contentType: 'application/vnd.probara.metadata+json',
    body: Buffer.from(JSON.stringify(message)),
  };
}

function capturingLogger() {
  const lines: string[] = [];
  const logger: Logger = {
    debug: (message) => lines.push(`debug: ${message}`),
    info: (message) => lines.push(`info: ${message}`),
    warn: (message) => lines.push(`warn: ${message}`),
    error: (message) => lines.push(`error: ${message}`),
  };
  return { logger, lines, above: () => lines.filter((line) => !line.startsWith('debug: ')) };
}

async function runEmpty(options: ProbaraPlaywrightOptions) {
  const reporter = new ProbaraPlaywrightReporter(options);
  reporter.onBegin(fakeConfig());
  return reporter.onEnd();
}

describe('ProbaraPlaywrightReporter lifecycle', () => {
  it('prints nothing of its own to stdio, so Playwright keeps its terminal reporter', () => {
    expect(new ProbaraPlaywrightReporter().printsToStdio()).toBe(false);
  });

  it('stays quiet when reporting is not configured', async () => {
    const log = capturingLogger();
    await expect(runEmpty({ env: {}, logger: log.logger })).resolves.toBeUndefined();
    expect(log.above()).toEqual([]);
  });

  it('logs each configuration problem on stderr, never on stdout, and never throws', async () => {
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(runEmpty({ env: { PROBARA_API_TOKEN: TOKEN } })).resolves.toBeUndefined();

    expect(stderr.mock.calls.flat()).toEqual([
      expect.stringMatching(/^\[probara\] Probara reporting is off: .*PROBARA_PROJECT/),
    ]);
    expect(stdout).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(JSON.stringify(stderr.mock.calls)).not.toContain(TOKEN);
  });

  it('turns reporting off on a PROBARA_CAPTURE_OUTPUT that is not a boolean, naming it', async () => {
    const log = capturingLogger();
    await runEmpty({
      env: { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'PRB', PROBARA_CAPTURE_OUTPUT: 'verbose' },
      logger: log.logger,
    });
    expect(log.above()).toEqual([
      'error: Probara reporting is off: PROBARA_CAPTURE_OUTPUT must be true or false',
    ]);
  });

  it('turns reporting off on a captureOutput option that is not a boolean', async () => {
    const log = capturingLogger();
    await runEmpty({
      env: { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'PRB' },
      captureOutput: 'yes' as unknown as boolean,
      logger: log.logger,
    });
    expect(log.above()).toEqual([
      'error: Probara reporting is off: captureOutput must be true or false',
    ]);
  });

  it('turns reporting off on a project that is not a project code, naming it but not its value', async () => {
    const variable = capturingLogger();
    await runEmpty({
      env: { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'shop-e2e' },
      logger: variable.logger,
    });
    const option = capturingLogger();
    await runEmpty({
      env: { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'PRB' },
      projectId: 'web',
      logger: option.logger,
    });

    expect(variable.above()).toEqual([
      'error: Probara reporting is off: PROBARA_PROJECT is not a project code (capital letters and digits, such as WEB)',
    ]);
    expect(option.above()).toEqual([
      'error: Probara reporting is off: projectId is not a project code (capital letters and digits, such as WEB)',
    ]);
  });

  it('never throws into Playwright, even on options that are not an object', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reporter = new ProbaraPlaywrightReporter(null as unknown as ProbaraPlaywrightOptions);
    expect(() => {
      reporter.onBegin(fakeConfig());
    }).not.toThrow();
    await expect(reporter.onEnd()).resolves.toBeUndefined();
  });

  it('logs one redacted error line when it cannot start, and reports nothing', async () => {
    const log = capturingLogger();
    const reporter = new ProbaraPlaywrightReporter({
      env: { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'PRB' },
      logger: log.logger,
    });
    const config = fakeConfig();
    Object.defineProperty(config, 'rootDir', {
      get: () => {
        throw new Error(`no root for ${TOKEN}`);
      },
    });

    expect(() => {
      reporter.onBegin(config);
    }).not.toThrow();
    reporter.onTestEnd(fakeTest(), fakeResult());
    await reporter.onEnd();

    expect(log.above()).toEqual([
      'error: Probara reporting is off: the reporter could not start: no root for [redacted]',
    ]);
  });

  it('ends quietly when Playwright never began the run', async () => {
    await expect(new ProbaraPlaywrightReporter().onEnd()).resolves.toBeUndefined();
  });
});

describe('ProbaraPlaywrightReporter with a results file', () => {
  it('writes every attempt to the results file while reporting is off, and logs no sending line', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'probara-pw-results-'));
    try {
      const path = join(dir, 'results.json');
      const log = capturingLogger();
      const reporter = new ProbaraPlaywrightReporter({
        env: { PROBARA_ENABLED: 'false', PROBARA_PROJECT: 'PRB', PROBARA_RESULTS_FILE: path },
        logger: log.logger,
      });
      reporter.onBegin(fakeConfig());
      reporter.onTestEnd(fakeTest({ titles: ['PRB-7 logs in'] }), fakeResult({ status: 'failed' }));
      await reporter.onEnd();

      const file = JSON.parse(await readFile(path, 'utf8')) as {
        project: string;
        results: { caseDisplayId?: string; status: string }[];
      };
      expect(file.project).toBe('PRB');
      expect(file.results).toEqual([
        expect.objectContaining({ caseDisplayId: 'PRB-7', status: 'failed' }),
      ]);
      expect(log.lines).not.toContainEqual(expect.stringContaining('Sending'));
      expect(log.lines).toContainEqual(
        `info: Wrote 1 result to ${path}: send them with probara import results ${path}`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('ProbaraPlaywrightReporter reporting a run', () => {
  let fake: FakeProbara;

  beforeEach(async () => {
    fake = await startFakeProbara({ token: TOKEN });
  });

  afterEach(async () => {
    await fake.close();
  });

  function start(options: ProbaraPlaywrightOptions = {}) {
    const log = capturingLogger();
    const reporter = new ProbaraPlaywrightReporter({
      env: { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'PRB', PROBARA_BASE_URL: fake.baseUrl },
      logger: log.logger,
      sleep: () => Promise.resolve(),
      ...options,
    });
    reporter.onBegin(fakeConfig());
    return { reporter, log };
  }

  it('sends every attempt as its own result, in attempt order, into one run it closes', async () => {
    const { reporter } = start();
    const flaky = fakeTest({ titles: ['login', 'is flaky'] });
    reporter.onTestEnd(
      flaky,
      fakeResult({ retry: 0, status: 'failed', errors: [{ message: 'boom' }] }),
    );
    reporter.onTestEnd(flaky, fakeResult({ retry: 1, status: 'passed' }));
    reporter.onTestEnd(fakeTest({ titles: ['login', 'logs in'] }), fakeResult());
    await reporter.onEnd();

    const [report] = fake.reports();
    expect(fake.reports()).toHaveLength(1);
    expect(
      report?.results.map((entry) => [entry.automationKey, entry.status, entry.notes]),
    ).toEqual([
      ['login.spec.ts > login > is flaky', 'failed', 'boom'],
      ['login.spec.ts > login > is flaky', 'passed', undefined],
      ['login.spec.ts > login > logs in', 'passed', undefined],
    ]);
    // The project travels with each result; it is not part of the key.
    expect(report?.results.map((entry) => entry.parameters)).toEqual([
      { project: 'chromium' },
      { project: 'chromium' },
      { project: 'chromium' },
    ]);
    // The project is a context value: shown on each result, never a parameter of a new case.
    expect(report?.results.map((entry) => entry.contextParameters)).toEqual([
      ['project'],
      ['project'],
      ['project'],
    ]);
    expect(report?.options?.close).toBe(true);
    expect(fake.runs()[0]?.state).toBe('closed');
  });

  it('names itself first in the User-Agent', async () => {
    const { reporter } = start();
    reporter.onTestEnd(fakeTest(), fakeResult());
    await reporter.onEnd();

    expect(fake.requestsTo('report')[0]?.headers['user-agent']).toMatch(
      new RegExp(`^probara-playwright-reporter/${VERSION.replaceAll('.', '\\.')} probara-core/`),
    );
  });

  it('takes the reporter options over the PROBARA_* variables', async () => {
    const { reporter } = start({
      projectId: 'WEB',
      baseUrl: fake.baseUrl,
      env: {
        PROBARA_API_TOKEN: TOKEN,
        PROBARA_PROJECT: 'PRB',
        PROBARA_BASE_URL: 'http://127.0.0.1:9',
      },
    });
    reporter.onTestEnd(fakeTest({ titles: ['WEB-5 PRB-6 logs in'] }), fakeResult());
    await reporter.onEnd();

    const [request] = fake.requestsTo('report');
    expect(request?.projectId).toBe('WEB');
    expect(fake.reports()[0]?.results[0]).toMatchObject({
      caseDisplayId: 'WEB-5',
      automationKey: 'login.spec.ts > PRB-6 logs in',
    });
  });

  it('asks Probara to assign the failed results to the members of assignFailedTo', async () => {
    const { reporter } = start({ assignFailedTo: ['ana@example.com'] });
    reporter.onTestEnd(fakeTest(), fakeResult({ status: 'failed', errors: [{ message: 'boom' }] }));
    await reporter.onEnd();

    expect(fake.reports()[0]?.options?.assignFailedTo).toEqual(['ana@example.com']);
    expect(fake.assignments()).toEqual([
      expect.objectContaining({ email: 'ana@example.com' }) as unknown,
    ]);
  });

  it('sends the cases of each listed project into a run of that project, and drops the others', async () => {
    const { reporter, log } = start({ projects: ['WEB'] });
    reporter.onTestEnd(fakeTest({ titles: ['WEB-3 PRB-4 logs in'] }), fakeResult());
    reporter.onTestEnd(
      fakeTest({ titles: ['logs out'] }),
      fakeResult({ annotations: [{ type: 'probara_case', description: 'OPS-1' }] }),
    );
    await reporter.onEnd();

    const reports = fake
      .requestsTo('report')
      .map((request) => [
        request.projectId,
        (
          request.body as { results: { caseDisplayId?: string; automationKey?: string }[] }
        ).results.map((entry) => [entry.caseDisplayId, entry.automationKey]),
      ]);
    expect(reports).toEqual([
      ['PRB', [['PRB-4', 'login.spec.ts > logs in']]],
      ['WEB', [['WEB-3', 'login.spec.ts > logs in']]],
    ]);
    expect(fake.runs().map((run) => [run.projectId, run.state])).toEqual([
      ['PRB', 'closed'],
      ['WEB', 'closed'],
    ]);
    expect(log.above()).toContainEqual(
      expect.stringMatching(/^warn: Did not send the results linked to cases of OPS: /),
    );
    // The attempt linked only to OPS is not sent: the count leaves it out and says why.
    expect(log.above()).toContainEqual(
      'info: Sending 1 result of 1 test (1 passed, 0 failed, 0 skipped, 0 blocked); 1 linked only to cases of unlisted projects',
    );
  });

  it('creates the run with the references by name of its options and variables', async () => {
    const { reporter } = start({
      run: {
        name: 'Nightly',
        milestone: 'Sprint 12',
        configurations: [{ group: 'OS', name: 'Linux' }],
      },
      env: {
        PROBARA_API_TOKEN: TOKEN,
        PROBARA_PROJECT: 'PRB',
        PROBARA_BASE_URL: fake.baseUrl,
        PROBARA_ENVIRONMENT: 'staging',
        PROBARA_PLAN: 'PLAN-2',
      },
    });
    reporter.onTestEnd(fakeTest(), fakeResult());
    await reporter.onEnd();

    expect(fake.runs()[0]?.created).toEqual({
      name: 'Nightly',
      environment: 'staging',
      milestone: 'Sprint 12',
      plan: 'PLAN-2',
      configurations: [{ group: 'OS', name: 'Linux' }],
    });
  });

  it('sends a test that links several cases once per case, with the same key', async () => {
    const { reporter } = start();
    reporter.onTestEnd(fakeTest({ titles: ['PRB-12 PRB-13 logs in'] }), fakeResult());
    await reporter.onEnd();

    expect(
      fake.reports()[0]?.results.map((entry) => [entry.caseDisplayId, entry.automationKey]),
    ).toEqual([
      ['PRB-12', 'login.spec.ts > logs in'],
      ['PRB-13', 'login.spec.ts > logs in'],
    ]);
  });

  it("applies core's status mapping and filter, and counts what it sends after them", async () => {
    const { reporter, log } = start({
      statusMapping: { failed: 'blocked' },
      statusFilter: ['skipped'],
    });
    reporter.onTestEnd(fakeTest({ titles: ['fails'] }), fakeResult({ status: 'failed' }));
    reporter.onTestEnd(
      fakeTest({ titles: ['is skipped'], expectedStatus: 'skipped' }),
      fakeResult({ status: 'skipped' }),
    );
    await reporter.onEnd();

    expect(fake.reports()[0]?.results.map((entry) => entry.status)).toEqual(['blocked']);
    expect(log.above()[0]).toBe(
      'info: Sending 1 result of 1 test (0 passed, 0 failed, 0 skipped, 1 blocked); 1 left out by statusFilter',
    );
  });

  it("maps Playwright's own statuses, and lets the status of the test win", async () => {
    await fake.close();
    fake = await startFakeProbara({
      token: TOKEN,
      statuses: [
        { slug: 'environment', outcome: 'none' },
        { slug: 'known_issue', outcome: 'none' },
      ],
    });
    const { reporter } = start({ statusMapping: { timedOut: 'environment', failed: 'blocked' } });
    const fails = (title: string, result: Parameters<typeof fakeResult>[0]) => {
      reporter.onTestEnd(fakeTest({ titles: [title] }), fakeResult(result));
    };
    fails('times out', { status: 'timedOut' });
    fails('fails', { status: 'failed' });
    fails('is known', {
      status: 'timedOut',
      annotations: [{ type: 'probara_status', description: 'known_issue' }],
    });
    await reporter.onEnd();

    expect(fake.reports()[0]?.results.map((entry) => entry.status)).toEqual([
      'environment',
      'blocked',
      'known_issue',
    ]);
  });

  it('logs the counts of what it handed over, then core logs the run link', async () => {
    const { reporter, log } = start();
    const flaky = fakeTest({ titles: ['is flaky'] });
    reporter.onTestEnd(flaky, fakeResult({ retry: 0, status: 'failed' }));
    reporter.onTestEnd(flaky, fakeResult({ retry: 1, status: 'passed' }));
    reporter.onTestEnd(
      fakeTest({ titles: ['is skipped'], expectedStatus: 'skipped' }),
      fakeResult({ status: 'skipped' }),
    );
    await reporter.onEnd();

    expect(log.above()).toEqual([
      'info: Sending 3 results of 2 tests (1 passed, 1 failed, 1 skipped, 0 blocked)',
      `info: Recorded 3 results (2 new cases, 0 unmatched) in R-1 (closed): ${fake.baseUrl}/projects/PRB/runs/R-1`,
    ]);
  });

  it('uploads the attachments of each attempt to its own result', async () => {
    const { reporter } = start();
    const test = fakeTest({ titles: ['is flaky'] });
    reporter.onTestEnd(
      test,
      fakeResult({
        retry: 0,
        status: 'failed',
        attachments: [{ name: 'first', contentType: 'text/plain', body: Buffer.from('attempt 1') }],
      }),
    );
    reporter.onTestEnd(
      test,
      fakeResult({
        retry: 1,
        attachments: [
          { name: 'second', contentType: 'text/plain', body: Buffer.from('attempt 2') },
        ],
      }),
    );
    await reporter.onEnd();

    const staged = fake.requestsTo('stage').map((request) => [request.resultUlid, request.body]);
    expect(staged).toEqual([
      [
        expect.any(String),
        [expect.objectContaining({ name: 'first.txt', type: 'text/plain', size: 9 })],
      ],
      [
        expect.any(String),
        [expect.objectContaining({ name: 'second.txt', type: 'text/plain', size: 9 })],
      ],
    ]);
    expect(staged[0]?.[0]).not.toBe(staged[1]?.[0]);
  });

  it('attaches stdout and stderr with PROBARA_CAPTURE_OUTPUT', async () => {
    const { reporter } = start({
      env: {
        PROBARA_API_TOKEN: TOKEN,
        PROBARA_PROJECT: 'PRB',
        PROBARA_BASE_URL: fake.baseUrl,
        PROBARA_CAPTURE_OUTPUT: 'true',
      },
    });
    reporter.onTestEnd(fakeTest(), fakeResult({ stdout: ['hello\n'], stderr: ['oops\n'] }));
    await reporter.onEnd();

    expect(fake.stagedFiles()).toEqual([
      expect.objectContaining({ name: 'stdout.log', type: 'text/plain', size: 6 }),
      expect.objectContaining({ name: 'stderr.log', type: 'text/plain', size: 5 }),
    ]);
  });

  it('attaches no output by default, and none when the option turns it off', async () => {
    const off = start({
      captureOutput: false,
      env: {
        PROBARA_API_TOKEN: TOKEN,
        PROBARA_PROJECT: 'PRB',
        PROBARA_BASE_URL: fake.baseUrl,
        PROBARA_CAPTURE_OUTPUT: 'true',
      },
    });
    off.reporter.onTestEnd(fakeTest(), fakeResult({ stdout: ['hello\n'] }));
    await off.reporter.onEnd();
    const byDefault = start();
    byDefault.reporter.onTestEnd(fakeTest(), fakeResult({ stdout: ['hello\n'] }));
    await byDefault.reporter.onEnd();

    expect(fake.requestsTo('report')).toHaveLength(2);
    expect(fake.stagedFiles()).toEqual([]);
  });

  it('never changes the outcome of the Playwright run when reporting fails', async () => {
    fake.fail('report', { status: 422 });
    const { reporter, log } = start();
    reporter.onTestEnd(fakeTest(), fakeResult());

    await expect(reporter.onEnd()).resolves.toBeUndefined();
    expect(log.above().some((line) => line.startsWith('error: 1 result was not sent'))).toBe(true);
  });

  it('logs one redacted error line for an attempt it cannot translate, and sends the others', async () => {
    const { reporter, log } = start();
    const broken = fakeTest();
    broken.titlePath = () => {
      throw new Error(`broken title for ${TOKEN}`);
    };
    reporter.onTestEnd(broken, fakeResult());
    reporter.onTestEnd(fakeTest(), fakeResult());
    await reporter.onEnd();

    expect(fake.reports()[0]?.results).toHaveLength(1);
    expect(log.above()[0]).toBe(
      'error: Could not report an attempt of "logs in": broken title for [redacted]',
    );
  });

  it('applies the metadata of probara.*: title, suite, comment before the error, ignored attempts', async () => {
    const { reporter, log } = start();
    const test = fakeTest({ titles: ['checkout', 'pays'] });
    reporter.onTestEnd(
      test,
      fakeResult({ retry: 0, status: 'failed', attachments: [metadata({ type: 'ignore' })] }),
    );
    reporter.onTestEnd(
      test,
      fakeResult({
        retry: 1,
        status: 'failed',
        errors: [{ message: 'Expected 1' }],
        attachments: [
          metadata({ type: 'title', value: 'Pays with a saved card' }),
          metadata({ type: 'suite', value: ['Payments'] }),
          metadata({ type: 'comment', value: 'Seen on staging only' }),
        ],
      }),
    );
    await reporter.onEnd();

    expect(fake.reports()[0]?.results).toEqual([
      expect.objectContaining({
        automationKey: 'login.spec.ts > checkout > pays',
        title: 'Pays with a saved card',
        suitePath: ['Payments'],
        notes: 'Seen on staging only\n\nExpected 1',
      }),
    ]);
    // The metadata is read, never uploaded.
    expect(fake.stagedFiles()).toEqual([]);
    expect(log.above()[0]).toBe(
      'info: Sending 1 result of 1 test (0 passed, 1 failed, 0 skipped, 0 blocked); 1 ignored with probara.ignore()',
    );
  });

  it('warns once about malformed metadata, and sends the rest of it', async () => {
    const { reporter, log } = start();
    for (const title of ['one', 'two']) {
      reporter.onTestEnd(
        fakeTest({ titles: [title] }),
        fakeResult({
          attachments: [
            metadata({ type: 'title', value: 7 }),
            metadata({ type: 'tags', value: ['smoke'] }),
          ],
        }),
      );
    }
    await reporter.onEnd();

    expect(fake.reports()[0]?.results).toHaveLength(2);
    expect(log.lines.filter((line) => line.includes('malformed'))).toEqual([
      'warn: Ignored malformed probara metadata (type "title") (first seen in "one"; repeats are logged at debug)',
      'debug: Ignored malformed probara metadata (type "title") ("two")',
    ]);
    expect(fake.reports()[0]?.results.map((entry) => entry.case)).toEqual([
      { tags: ['smoke'] },
      { tags: ['smoke'] },
    ]);
    expect(log.lines.some((line) => line.includes('Not sent until'))).toBe(false);
  });

  it('sends nothing, and never throws, for results after the run ended', async () => {
    const { reporter } = start();
    await reporter.onEnd();
    expect(() => {
      reporter.onTestEnd(fakeTest(), fakeResult());
    }).not.toThrow();
    expect(fake.requestsTo('report')).toHaveLength(0);
  });
});
