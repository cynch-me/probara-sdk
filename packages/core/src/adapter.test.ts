import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAdapterSession,
  linksOnlyUnlistedProjects,
  logAdapterError,
  resolveAdapterSetup,
} from './adapter.js';
import type { Logger } from './logger.js';
import { createReporter } from './reporter.js';
import type { TestResultInput } from './result.js';
import { readRunVerdicts } from './run-verdict.js';
import type { SnapSummary } from './snap.js';

const TOKEN = 'probara_app_secret-token';

function recordingLogger() {
  const lines: string[] = [];
  const logger: Logger = {
    debug: (message) => lines.push(`debug: ${message}`),
    info: (message) => lines.push(`info: ${message}`),
    warn: (message) => lines.push(`warn: ${message}`),
    error: (message) => lines.push(`error: ${message}`),
  };
  return { lines, logger };
}

function result(status: TestResultInput['status'], ids: string[] = []): TestResultInput {
  return {
    identity: { titlePath: ['a test'] },
    status,
    ...(ids.length === 1 ? { caseDisplayId: ids[0] } : {}),
    ...(ids.length > 1 ? { caseDisplayIds: ids } : {}),
  };
}

const scratch = mkdtempSync(join(tmpdir(), 'probara-core-adapter-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveAdapterSetup', () => {
  const context = { rootDir: '/work/shop', clientName: 'probara-jest-reporter/1.0.0' };

  it('gives core the options with the adapter root, client name and a logger on stderr', () => {
    const env = { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'SHOP', PROBARA_PROJECTS: 'WEB,API' };
    const setup = resolveAdapterSetup({ env, statusFilter: ['skipped'] }, context);

    expect(setup.core).toMatchObject({
      env,
      rootDir: '/work/shop',
      clientName: 'probara-jest-reporter/1.0.0',
      statusFilter: ['skipped'],
    });
    expect(setup.core.adapterProblems).toBeUndefined();
    expect(setup.projectCodes).toEqual(['SHOP', 'WEB', 'API']);
    expect(setup.statusRules).toMatchObject({ statusMapping: {}, statusFilter: ['skipped'] });

    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    setup.core.logger?.info('hello');
    setup.core.logger?.debug('hidden');
    expect(stderr.mock.calls).toEqual([['[probara] hello']]);
    expect(stdout).not.toHaveBeenCalled();
  });

  it('logs on stdout instead when the adapter asks for it', () => {
    const setup = resolveAdapterSetup(
      { env: { PROBARA_DEBUG: 'true' } },
      { ...context, logStream: 'stdout' },
    );
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    setup.core.logger?.warn('careful');
    setup.core.logger?.debug('shown');
    expect(stdout.mock.calls).toEqual([['[probara] careful'], ['[probara] shown']]);
    expect(stderr).not.toHaveBeenCalled();
  });

  it('keeps the rootDir and logger the options give, and passes the adapter problems on', () => {
    const { logger } = recordingLogger();
    const setup = resolveAdapterSetup(
      { env: {}, apiToken: TOKEN, projectId: 'WEB', rootDir: '/elsewhere', logger },
      { ...context, adapterProblems: ['captureOutput must be true or false'] },
    );
    expect(setup.core.rootDir).toBe('/elsewhere');
    expect(setup.core.logger).toBe(logger);
    expect(setup.core.adapterProblems).toEqual(['captureOutput must be true or false']);
    expect(setup.projectCodes).toEqual(['WEB']);
  });

  it('logs debug lines when PROBARA_DEBUG is on, even while the configuration has problems', () => {
    const setup = resolveAdapterSetup(
      { env: { PROBARA_DEBUG: 'true', PROBARA_API_TOKEN: TOKEN } },
      context,
    );
    expect(setup.statusRules).toBeUndefined();
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setup.core.logger?.debug('shown');
    expect(stderr.mock.calls).toEqual([['[probara] shown']]);
  });

  it('lets a job without a token that can sign in to Snap send its screenshots, and only them', async () => {
    const { lines, logger } = recordingLogger();
    const env = {
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'push',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://pipelines.actions.test/oidc',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'gh-request-token',
      PROBARA_PROJECT: 'SHOP',
    };
    const fetch = vi.fn<typeof globalThis.fetch>();
    const setup = resolveAdapterSetup({ env, logger, fetch }, { ...context, snap: true });

    expect(setup.snapOnly).toBe(true);
    const reporter = createReporter(setup.core);
    expect(reporter).toMatchObject({ enabled: false, acceptsResults: true });
    reporter.addResult(result('passed'));
    expect(await reporter.complete()).toMatchObject({ status: 'disabled', errors: [] });
    expect(fetch).not.toHaveBeenCalled();
    expect(lines).toEqual([
      'info: The API token is not set: this job sends only its Snap screenshots, not its test results',
    ]);

    const snapless = resolveAdapterSetup({ env, logger }, context);
    expect(snapless.snapOnly).toBe(false);
    expect(createReporter(snapless.core).enabled).toBe(false);
    expect(lines.at(-1)).toContain('error: Probara reporting is off: The API token is not set');
    for (const change of [{ PROBARA_API_TOKEN: TOKEN }, { PROBARA_ENABLED: 'false' }]) {
      const other = { env: { ...env, ...change }, logger };
      expect(resolveAdapterSetup(other, { ...context, snap: true }).snapOnly).toBe(false);
    }
    const faulty = { ...context, snap: true, adapterProblems: ['snapMode must be ci'] };
    expect(resolveAdapterSetup({ env, logger }, faulty).snapOnly).toBe(false);
  });

  it('reports the results of a fork that has a GitHub token, although it could also only sign in to Snap', () => {
    const eventPath = join(scratch, 'event.json');
    writeFileSync(
      eventPath,
      JSON.stringify({ pull_request: { head: { repo: { full_name: 'octocat/shop' } } } }),
    );
    const env = {
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_RUN_ID: '9876',
      GITHUB_REPOSITORY: 'acme/shop',
      GITHUB_EVENT_PATH: eventPath,
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://pipelines.actions.test/oidc',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'gh-request-token',
      PROBARA_PROJECT: 'SHOP',
    };
    const { logger } = recordingLogger();
    const setupOf = (more: Record<string, string>) =>
      resolveAdapterSetup({ env: { ...env, ...more }, logger }, { ...context, snap: true });

    const reporting = setupOf({ GITHUB_TOKEN: 'ghs_job_token' });
    expect(reporting.snapOnly).toBe(false);
    expect(createReporter(reporting.core).enabled).toBe(true);
    expect(setupOf({}).snapOnly).toBe(true);
  });

  it('lets a run without a connection take its screenshots when it saves them or must fail', async () => {
    const { lines, logger } = recordingLogger();
    const offline = { ...context, snap: true, snapOffline: true };
    for (const env of [{}, { PROBARA_PROJECT: 'SHOP' }]) {
      const setup = resolveAdapterSetup({ env, logger }, offline);
      expect(setup.snapOnly).toBe(true);
      const reporter = createReporter(setup.core);
      reporter.addResult(result('passed'));
      expect(await reporter.complete()).toMatchObject({ status: 'disabled', errors: [] });
      expect(lines.at(-1)).toMatch(/^info: This job sends no test results: .*token/i);
    }
    for (const env of [
      { PROBARA_ENABLED: 'false' },
      { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'SHOP' },
    ]) {
      expect(resolveAdapterSetup({ env, logger }, offline).snapOnly).toBe(false);
    }
    expect(resolveAdapterSetup({ env: {}, logger }, { ...offline, snap: false }).snapOnly).toBe(
      false,
    );
  });

  it('says why a run that must send its screenshots fails', () => {
    const failed = { status: 'failed', screenshots: 0, files: 0, error: { message: 'HTTP 500' } };
    const failureOf = (env: Record<string, string>, extra = {}, status = 'failed') =>
      resolveAdapterSetup(
        { env, logger: recordingLogger().logger },
        { ...context, snap: true, snapOffline: true, ...extra },
      ).snapFailure({ ...failed, status } as SnapSummary, true);
    const required = { snapRequired: true };

    expect(failureOf({}, required)).toBe(
      'The run fails because its Snap screenshots were not sent (snapFailOnUploadFailure): HTTP 500',
    );
    expect(failureOf({})).toBeUndefined();
    expect(failureOf({ PROBARA_ENABLED: 'false' }, required)).toBeUndefined();
    for (const status of ['uploaded', 'empty', 'disabled', 'saved']) {
      expect(failureOf({}, required, status)).toBeUndefined();
    }
    const wrong = { ...required, snapProblems: ['snapMode must be ci or monitoring'] };
    expect(failureOf({}, wrong, 'empty')).toContain('snapMode must be ci or monitoring');
  });

  it('tells probara run of a run that must fail, so quarantine never excuses it', () => {
    const file = join(scratch, 'verdicts.jsonl');
    const setup = resolveAdapterSetup(
      { env: { PROBARA_RUN_VERDICT_FILE: file }, logger: recordingLogger().logger },
      { ...context, snap: true, snapOffline: true, snapRequired: true },
    );
    const summaryOf = (status: string) => ({ status, error: { message: 'x' } }) as SnapSummary;
    setup.snapFailure(summaryOf('uploaded'), true);
    expect(existsSync(file)).toBe(false);
    setup.snapFailure(summaryOf('failed'), true);
    expect(readRunVerdicts(file)).toEqual([
      { client: context.clientName, status: 'snap_failed', exitCodes: [] },
    ]);
  });

  it('fails a run on a wrong Snap option only when it takes part, and never on another option', () => {
    const { logger } = recordingLogger();
    const required = { ...context, snap: true, snapOffline: true, snapRequired: true };
    const snapProblems = ['snapMode must be ci or monitoring'];
    const adapterProblems = ['captureOutput must be true or false'];
    const configured = { PROBARA_API_TOKEN: 'prb_x', PROBARA_PROJECT: 'SHOP' };

    const wrong = resolveAdapterSetup({ env: configured, logger }, { ...required, snapProblems });
    expect(wrong.snapFailure(undefined, false)).toBeUndefined();
    expect(wrong.snapFailure(undefined, true)).toContain(snapProblems[0]);
    expect(wrong.snapOnly).toBe(true);
    expect(wrong.core.adapterProblems).toEqual(snapProblems);

    const other = resolveAdapterSetup(
      { env: configured, logger },
      { ...required, adapterProblems },
    );
    expect(other.snapFailure(undefined, true)).toBeUndefined();
    expect(other.snapOnly).toBe(true);
    const lines = recordingLogger();
    createReporter({ ...other.core, logger: lines.logger });
    expect(lines.lines).toEqual([
      'error: This job sends no test results: captureOutput must be true or false',
    ]);
    expect(
      resolveAdapterSetup({ env: configured, logger }, { ...context, snap: true, adapterProblems })
        .snapOnly,
    ).toBe(false);
  });

  it('still reads the project codes while reporting is off, for the results file', () => {
    const off = resolveAdapterSetup(
      { env: { PROBARA_ENABLED: 'false', PROBARA_PROJECT: 'SHOP', PROBARA_PROJECTS: 'WEB' } },
      context,
    );
    expect(off.projectCodes).toEqual(['SHOP', 'WEB']);
    expect(off.statusRules).toBeUndefined();

    const unconfigured = resolveAdapterSetup({ env: {} }, context);
    expect(unconfigured.projectCodes).toEqual([]);
  });
});

describe('linksOnlyUnlistedProjects', () => {
  it('is true when every linked case belongs to a project that is not listed', () => {
    expect(linksOnlyUnlistedProjects(result('passed', ['API-1']), ['SHOP', 'WEB'])).toBe(true);
    expect(linksOnlyUnlistedProjects(result('passed', ['API-1', 'X-2']), ['SHOP'])).toBe(true);
  });

  it('is false with a listed case, no case, no project, or an id that is not a case id', () => {
    expect(linksOnlyUnlistedProjects(result('passed', ['API-1', 'WEB-2']), ['WEB'])).toBe(false);
    expect(linksOnlyUnlistedProjects(result('passed'), ['WEB'])).toBe(false);
    expect(linksOnlyUnlistedProjects(result('passed', ['API-1']), [])).toBe(false);
    expect(linksOnlyUnlistedProjects(result('passed', ['not an id']), ['WEB'])).toBe(false);
  });
});

describe('createAdapterSession', () => {
  it('counts results as core sends them, and says so in one line', () => {
    const session = createAdapterSession({
      statusRules: { statusMapping: { skipped: 'blocked' }, statusFilter: ['passed'] },
      projectCodes: ['SHOP'],
    });
    const first = {};
    const second = {};
    session.count(result('failed'), first);
    session.count(result('failed'), first);
    session.count(result('skipped'), second);
    session.count(result('passed'), second);
    session.count(result('failed', ['API-3']), second);
    session.countIgnored();

    expect(session.summaryLine()).toBe(
      'Sending 3 results of 2 tests (0 passed, 2 failed, 0 skipped, 1 blocked); 1 left out by statusFilter; 1 ignored with probara.ignore(); 1 linked only to cases of unlisted projects',
    );
  });

  it('counts the other statuses after the usual ones, by their slug', () => {
    const session = createAdapterSession({
      statusRules: { statusMapping: { skipped: 'invalid', timedout: 'timeout' }, statusFilter: [] },
    });
    session.count(result('failed'), 1);
    session.count(result('skipped'), 2);
    session.count({ ...result('failed'), nativeStatus: 'timedOut' }, 3);
    session.count({ ...result('failed'), ownStatus: 'known_issue' }, 4);
    session.count({ ...result('passed'), ownStatus: 'known_issue' }, 5);

    expect(session.summaryLine()).toBe(
      'Sending 5 results of 5 tests (0 passed, 1 failed, 0 skipped, 0 blocked, 1 invalid, 1 timeout, 2 known_issue)',
    );
  });

  it('writes one result and one test in the singular, and nothing when nothing was counted', () => {
    const session = createAdapterSession();
    expect(session.summaryLine()).toBeUndefined();
    session.count(result('passed'), 'test');
    expect(session.summaryLine()).toBe(
      'Sending 1 result of 1 test (1 passed, 0 failed, 0 skipped, 0 blocked)',
    );

    const ignoredOnly = createAdapterSession();
    ignoredOnly.countIgnored();
    expect(ignoredOnly.summaryLine()).toBe(
      'Sending 0 results of 0 tests (0 passed, 0 failed, 0 skipped, 0 blocked); 1 ignored with probara.ignore()',
    );
  });

  it('warns about a problem the first time, then logs it at debug', () => {
    const { lines, logger } = recordingLogger();
    const session = createAdapterSession({ logger });
    session.warnOnce('Ignored malformed probara metadata (type "x")', '"pays"');
    session.warnOnce('Ignored malformed probara metadata (type "x")', '"refunds"');
    session.warnOnce('Another problem', '"refunds"');
    expect(lines).toEqual([
      'warn: Ignored malformed probara metadata (type "x") (first seen in "pays"; repeats are logged at debug)',
      'debug: Ignored malformed probara metadata (type "x") ("refunds")',
      'warn: Another problem (first seen in "refunds"; repeats are logged at debug)',
    ]);
  });
});

describe('logAdapterError', () => {
  it('logs one error line without the token of the options or of the environment', () => {
    const { lines, logger } = recordingLogger();
    logAdapterError(`failed with ${TOKEN}`, { apiToken: ` ${TOKEN} ` }, logger);
    logAdapterError('failed with env-token', { env: { PROBARA_API_TOKEN: 'env-token' } }, logger);
    expect(lines).toEqual(['error: failed with [redacted]', 'error: failed with [redacted]']);
  });

  it("uses the options' logger, else the console on stderr, whatever the options are", () => {
    const { lines, logger } = recordingLogger();
    logAdapterError('from options', { logger });
    expect(lines).toEqual(['error: from options']);

    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logAdapterError('no options', null);
    logAdapterError('odd options', 42);
    expect(stderr.mock.calls).toEqual([['[probara] no options'], ['[probara] odd options']]);
  });

  it('falls back to the console on stdout when the adapter logs there', () => {
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    logAdapterError(`failed with ${TOKEN}`, { apiToken: TOKEN }, undefined, 'stdout');
    expect(stdout.mock.calls).toEqual([['[probara] failed with [redacted]']]);
    expect(stderr).not.toHaveBeenCalled();
  });

  it('never throws, even when the logger does', () => {
    const throwing: Logger = {
      debug() {},
      info() {},
      warn() {},
      error() {
        throw new Error('broken logger');
      },
    };
    expect(() => {
      logAdapterError('x', {}, throwing);
    }).not.toThrow();
    const hostile = Object.defineProperty({}, 'apiToken', {
      get() {
        throw new Error('hostile getter');
      },
    });
    expect(() => {
      logAdapterError('x', hostile, throwing);
    }).not.toThrow();
  });
});
