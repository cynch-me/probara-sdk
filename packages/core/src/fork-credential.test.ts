import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeRun } from './close-run.js';
import { resolveConfig } from './config.js';
import { loadRepeatPlan } from './new-tests.js';
import { createReporter, type ReporterOptions } from './reporter.js';
import type { TestResultInput } from './result.js';

const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2W3';
const GITHUB_TOKEN = 'ghs_J0B_T0KEN_must_never_leak';

const FORK_TOKEN = 'probara_fork_SHOP';
const BASE_URL = 'https://app.probara.test';

interface Sent {
  route: string;
  authorization: string | undefined;
  redirect: string | undefined;
  body: Record<string, unknown>;
}

/** What the server answers, and what it was asked. */
let sent: Sent[];
let accepts: boolean;
let reportAnswer: { status: number; code: string } | undefined;
let fetchImpl: typeof fetch;

const quarantinedTest = {
  caseDisplayId: 'SHOP-1',
  automationKey: 'Cart > pays',
  title: 'pays',
  parameterNames: [],
  parameters: null,
  exceptParameters: [],
  status: 'flaky',
  source: 'automatic',
};
const repeatNewTests = {
  enabled: true,
  failOnFlaky: false,
  steps: [],
  faultyMinTests: 30,
  faultyPercent: 30,
};

beforeEach(() => {
  sent = [];
  accepts = true;
  reportAnswer = undefined;
  // A new function each time: a process exchanges once for each.
  fetchImpl = (url, init) => {
    const { pathname } = new URL(url instanceof Request ? url.url : url);
    const headers = init?.headers as Record<string, string>;
    const body = JSON.parse((init?.body as string | undefined) ?? '{}') as Record<string, unknown>;
    const route = pathname.split('/').at(-1) ?? '';
    sent.push({
      route,
      authorization: headers.Authorization,
      redirect: init?.redirect,
      body,
    });
    const answer = (status: number, value: unknown) =>
      Promise.resolve(new Response(JSON.stringify(value), { status }));
    const refuse = (status: number, code: string) =>
      answer(status, { error: { code, message: 'No' } });
    switch (route) {
      case 'fork-credentials':
        return accepts
          ? answer(201, { token: FORK_TOKEN, expiresAt: Date.now() + 60_000 })
          : refuse(404, 'not_found');
      case 'ci-policy':
        return answer(200, {
          quarantineEnabled: true,
          quarantined: [quarantinedTest],
          repeatNewTests,
          nextCursor: null,
        });
      case 'ci-known-tests':
        return answer(200, { items: [], nextCursor: null });
      case 'reports':
        return reportAnswer === undefined
          ? answer(201, {
              run: { ulid: RUN, displayId: 'R-1', state: 'closed' },
              upload: null,
              results: [{ outcome: 'recorded', caseUlid: RUN, resultUlid: RUN }],
              summary: { recorded: 1, created: 0, unmatched: 0 },
            })
          : refuse(reportAnswer.status, reportAnswer.code);
      default:
        return refuse(403, 'forbidden');
    }
  };
});
const events = mkdtempSync(join(tmpdir(), 'probara-core-fork-'));
afterAll(() => {
  rmSync(events, { recursive: true, force: true });
});

/** The event of a pull request whose branch is in `head`. */
function eventOf(head: string): string {
  const path = join(events, `${head.replace('/', '-')}.json`);
  const event = { pull_request: { head: { repo: { full_name: head } } } };
  writeFileSync(path, JSON.stringify(event));
  return path;
}

const routes = () => sent.map(({ route }) => route);

const env = (extra: Record<string, string | undefined> = {}) => ({
  PROBARA_PROJECT: 'SHOP',
  PROBARA_BASE_URL: BASE_URL,
  // GitHub sets the secret of a fork to nothing.
  PROBARA_API_TOKEN: '',
  GITHUB_ACTIONS: 'true',
  GITHUB_EVENT_NAME: 'pull_request',
  GITHUB_RUN_ID: '4242',
  GITHUB_TOKEN,
  GITHUB_REPOSITORY: 'acme/shop',
  GITHUB_EVENT_PATH: eventOf('octocat/shop'),
  ...extra,
});
const pays: TestResultInput = {
  identity: { titlePath: ['Cart', 'pays'] },
  status: 'failed',
  attachments: [{ name: 'log.txt', body: 'log', contentType: 'text/plain' }],
};

async function run(environment = env(), options: ReporterOptions = {}) {
  const lines: string[] = [];
  const at = (level: string) => (message: string) => {
    lines.push(`${level}: ${message}`);
  };
  const reporter = createReporter({
    env: environment,
    git: () => Promise.resolve({}),
    maxRetries: 0,
    fetch: fetchImpl,
    logger: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') },
    ...options,
  });
  reporter.addResult(pays);
  const summary = await reporter.complete({ failures: [pays], originalExitCode: 1 });
  expect(lines.join('\n') + JSON.stringify(summary)).not.toContain(GITHUB_TOKEN);
  return {
    summary,
    seen: lines.filter((line) => !line.startsWith('debug')),
  };
}

describe('the reports of a pull request from a fork', () => {
  it('exchanges the token of the job once, then reads the policy and reports with it', async () => {
    const { summary } = await run();
    expect(summary.quarantine?.status).toBe('excused');
    // No attachment and no close: the credential cannot make those calls.
    expect(routes()).toEqual(['fork-credentials', 'ci-policy', 'reports', 'reports']);
    const [exchange, ...calls] = sent;
    expect(exchange?.body).toEqual({
      projectCode: 'SHOP',
      workflowRunId: '4242',
      githubToken: GITHUB_TOKEN,
    });
    expect(exchange).toMatchObject({ authorization: undefined, redirect: 'error' });
    for (const { authorization, body } of calls) {
      expect(authorization).toBe(`Bearer ${FORK_TOKEN}`);
      expect(JSON.stringify(body)).not.toContain(GITHUB_TOKEN);
    }
    expect(calls.at(-1)?.body).toMatchObject({ options: { close: false } });

    await loadRepeatPlan({
      env: env(),
      fetch: fetchImpl,
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    });
    expect(routes().slice(4)).toEqual(['ci-policy', 'ci-known-tests']);
  });

  it('never names a run to reuse in the policy: the results of a fork go into a run of their own', async () => {
    await run(env({ PROBARA_RUN_ULID: '01J8Z0000000000000000000R2' }));
    expect(sent.find(({ route }) => route === 'ci-policy')?.body).toEqual({
      repository: 'acme/shop',
    });
  });

  it('warns once when Probara refuses, and keeps the exit code', async () => {
    accepts = false;
    const { summary, seen } = await run();
    expect(summary.quarantine).toMatchObject({ status: 'unavailable', exitCode: 1 });
    expect(routes()).toEqual(['fork-credentials']);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(
      /^warn: Probara does not take the results of this pull request from a fork.*pull-requests: read.*The exit code of the tests stays as it is$/,
    );
  });

  it.each([
    [403, 'forbidden'],
    [409, 'api_result_limit_exceeded'],
  ])('keeps the exit code when a report is answered %i %s', async (status, code) => {
    reportAnswer = { status, code };
    const { summary, seen } = await run();
    expect(summary.quarantine).toMatchObject({ status: 'blocked', exitCode: 1 });
    expect(seen.filter((line) => line.startsWith('error'))).toHaveLength(1);
  });

  it('prefers a token of its own over GITHUB_TOKEN, and any API token over both', async () => {
    await run(env({ PROBARA_GITHUB_TOKEN: 'ghs_other' }));
    expect(sent[0]?.body).toMatchObject({ githubToken: 'ghs_other' });
    sent = [];
    const own = await run(env({ PROBARA_API_TOKEN: 'probara_app_real' }));
    expect(own.summary.status).toBe('completed');
    expect(routes()).not.toContain('fork-credentials');
    expect(sent[0]?.authorization).toBe('Bearer probara_app_real');
  });

  it.each<[string, Record<string, string | undefined>]>([
    ['a push', { GITHUB_EVENT_NAME: 'push' }],
    ['pull_request_target', { GITHUB_EVENT_NAME: 'pull_request_target' }],
    ['a pull request of the repository itself', { GITHUB_EVENT_PATH: eventOf('Acme/Shop') }],
    ['a pull request whose event cannot be read', { GITHUB_EVENT_PATH: undefined }],
    ['another CI', { GITHUB_ACTIONS: undefined }],
    ['a job without the token', { GITHUB_TOKEN: undefined }],
    ['a job without a project', { PROBARA_PROJECT: undefined }],
    ['an address without encryption', { PROBARA_BASE_URL: 'http://probara.example.com' }],
  ])('exchanges nothing for %s', async (_what, extra) => {
    await run(env(extra));
    expect(sent).toEqual([]);
  });

  it('says what each pull request without a token needs', () => {
    const problemOf = (extra: Record<string, string | undefined>) => {
      const resolution = resolveConfig({}, env(extra), { forkReports: true });
      return !resolution.ok && !resolution.disabled ? resolution.problems.join('; ') : '';
    };
    const missing = 'The API token is not set: pass apiToken or set PROBARA_API_TOKEN';
    expect(problemOf({ GITHUB_EVENT_PATH: eventOf('acme/shop') })).toBe(
      `${missing}. This pull request is not from a fork, so the job can have the secret`,
    );
    expect(problemOf({ GITHUB_EVENT_PATH: undefined })).toBe(
      `${missing}. GITHUB_EVENT_PATH does not say whether this pull request is from a fork, whose job needs no API token`,
    );
    expect(problemOf({ GITHUB_TOKEN: undefined })).toContain(
      'a pull request from a fork gets no secrets: pass GITHUB_TOKEN to the job to report it',
    );
  });

  it('is only for what the credential may call', async () => {
    const summary = await closeRun({
      env: env(),
      fetch: fetchImpl,
      run: { ulid: RUN },
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    });
    expect(summary.status).toBe('failed');
    expect(sent).toEqual([]);
    expect(resolveConfig({}, env())).toMatchObject({ ok: false, disabled: false });
  });
});
