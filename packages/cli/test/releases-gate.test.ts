import { describe, expect, it } from 'vitest';
import { configuredEnv, runCli, TOKEN, type CliRun } from './support/run-cli.js';

const BASE_URL = 'https://probara.test';
const ENDPOINT = `${BASE_URL}/api/v1/projects/PRB/error-monitoring/releases/shop%401.4.2/gate`;

interface Sent {
  url: string;
  method: string | undefined;
  authorization: string | null;
  body: unknown;
}

type Answer = { status: number; body?: unknown };

interface Criterion {
  key: string;
  status: string;
  threshold: number | null;
  actual: number | null;
  reason: string;
}

const NOT_SET = 'No threshold is set for this criterion.';

function criterion(key: string, status = 'not_configured', reason = NOT_SET): Criterion {
  return { key, status, threshold: null, actual: null, reason };
}

function evaluated(status: 'pass' | 'fail', criteria: Criterion[]): Answer {
  return {
    status: 200,
    body: {
      version: 'shop@1.4.2',
      environment: null,
      statsPeriod: '14d',
      status,
      linkedTestRuns: 0,
      criteria,
    },
  };
}

const PASSING = evaluated('pass', [
  {
    key: 'crash_free_users',
    status: 'pass',
    threshold: 99,
    actual: 99.5,
    reason: 'Crash-free users is 99.5%, at or above the minimum of 99%.',
  },
  criterion('crash_free_sessions'),
  criterion('new_issues'),
  criterion('unresolved_high_priority_issues'),
  criterion('test_pass_rate', 'not_enough_data', 'No test run is linked to the release.'),
]);

const FAILING = evaluated('fail', [
  criterion('crash_free_users'),
  {
    key: 'crash_free_sessions',
    status: 'fail',
    threshold: 95,
    actual: 90,
    reason: 'Crash-free sessions is 90%, below the minimum of 95%.',
  },
  criterion('new_issues'),
  criterion('unresolved_high_priority_issues'),
  criterion('test_pass_rate'),
]);

/** A fetch that answers `answers` in turn (the last one again once they run out). */
function fakeFetch(answers: readonly Answer[] = [PASSING]) {
  const sent: Sent[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: input instanceof Request ? input.url : input.toString(),
      method: init?.method,
      authorization: new Headers(init?.headers).get('authorization'),
      body: init?.body ?? null,
    });
    const answer = answers[Math.min(sent.length, answers.length) - 1] ?? PASSING;
    return Promise.resolve(
      new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { fetch, sent };
}

async function gate(
  args: readonly string[],
  options: { fetch?: typeof globalThis.fetch; env?: Record<string, string | undefined> } = {},
): Promise<CliRun> {
  const result = await runCli(['releases', 'gate', ...args], {
    env: options.env ?? configuredEnv(BASE_URL),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  expect(result.stdout + result.stderr).not.toContain(TOKEN);
  return result;
}

describe('probara releases gate <version>', () => {
  it('passes (0), and prints each criterion with its status and reason', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await gate(['shop@1.4.2'], { fetch });

    expect(result.exitCode).toBe(0);
    expect(sent).toEqual([
      { url: ENDPOINT, method: 'GET', authorization: `Bearer ${TOKEN}`, body: null },
    ]);
    expect(result.stdout).toBe(
      [
        'crash_free_users                 pass             Crash-free users is 99.5%, at or above the minimum of 99%.',
        `crash_free_sessions              not_configured   ${NOT_SET}`,
        `new_issues                       not_configured   ${NOT_SET}`,
        `unresolved_high_priority_issues  not_configured   ${NOT_SET}`,
        'test_pass_rate                   not_enough_data  No test run is linked to the release.',
        '',
      ].join('\n'),
    );
    expect(result.stderr).toContain('[probara] Release shop@1.4.2 passes its gate');
  });

  it('fails (1) when a criterion fails', async () => {
    const { fetch } = fakeFetch([FAILING]);

    const result = await gate(['shop@1.4.2'], { fetch });

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      'crash_free_sessions              fail             Crash-free sessions is 90%, below the minimum of 95%.',
    );
    expect(result.stderr).toContain('Release shop@1.4.2 fails its gate');
  });

  it('asks for the period and the environment of --period and --environment', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await gate(['shop@1.4.2', '--period', '7d', '-e', 'production'], { fetch });

    expect(result.exitCode).toBe(0);
    expect(sent[0]?.url).toBe(`${ENDPOINT}?statsPeriod=7d&environment=production`);
  });

  it('asks the project of --project', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await gate(['shop@1.4.2', '--project', 'WEB'], { fetch });

    expect(result.exitCode).toBe(0);
    expect(sent[0]?.url).toBe(
      `${BASE_URL}/api/v1/projects/WEB/error-monitoring/releases/shop%401.4.2/gate`,
    );
  });

  it('prints the evaluation as JSON with --json, and still exits with its outcome', async () => {
    const { fetch } = fakeFetch([FAILING]);

    const result = await gate(['shop@1.4.2', '--json'], { fetch });

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual(FAILING.body);
  });
});

describe('probara releases gate answers', () => {
  it('is an error (2) when Probara refuses the evaluation, and prints it with --json', async () => {
    const { fetch, sent } = fakeFetch([
      { status: 404, body: { error: { code: 'not_found', message: 'Release not found' } } },
    ]);

    const result = await gate(['shop@1.4.2', '--json'], { fetch });

    expect(result.exitCode).toBe(2);
    expect(sent).toHaveLength(1);
    expect(result.stderr).toContain(
      'Could not evaluate the gate of release shop@1.4.2: Probara answered 404 not_found: Release not found',
    );
    expect(JSON.parse(result.stdout)).toEqual({
      status: 'failed',
      release: 'shop@1.4.2',
      error: 'Probara answered 404 not_found: Release not found',
    });
  });

  it('is an error (2) when Probara cannot be reached after the retries', async () => {
    const sent: string[] = [];
    const fetch = (input: string | URL | Request) => {
      sent.push(input instanceof Request ? input.url : input.toString());
      return Promise.reject(new Error('connect ECONNREFUSED'));
    };

    const result = await gate(['shop@1.4.2', '--max-retries', '0'], { fetch });

    expect(result.exitCode).toBe(2);
    expect(sent).toHaveLength(1);
    expect(result.stderr).toContain('Could not evaluate the gate of release shop@1.4.2');
  });

  it('is an error (2) when the answer is not an evaluation', async () => {
    const { fetch } = fakeFetch([{ status: 200, body: { version: 'shop@1.4.2' } }]);

    const result = await gate(['shop@1.4.2'], { fetch });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('Probara answered with a body that is not a gate evaluation');
  });

  it('evaluates nothing when reporting is disabled', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await gate(['shop@1.4.2', '--json'], {
      fetch,
      env: configuredEnv(BASE_URL, { PROBARA_ENABLED: 'false' }),
    });

    expect(result.exitCode).toBe(0);
    expect(sent).toEqual([]);
    expect(JSON.parse(result.stdout)).toEqual({ status: 'disabled' });
  });
});

describe('probara releases gate usage', () => {
  it.each([
    ['no version', [], 'Give the release version: probara releases gate <version>'],
    ['a second positional', ['shop@1.4.2', 'extra'], 'Unexpected argument "extra"'],
    [
      'an unknown --period',
      ['shop@1.4.2', '--period', '1y'],
      '--period takes 24h, 7d, 14d, 30d or 90d, not "1y"',
    ],
  ])('is a usage error (2) with %s, and sends nothing', async (_name, args, message) => {
    const { fetch, sent } = fakeFetch();

    const result = await gate(args, { fetch });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(message);
    expect(sent).toEqual([]);
  });

  it('is a usage error (2) without a token', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await gate(['shop@1.4.2'], { fetch, env: {} });

    expect(result.exitCode).toBe(2);
    expect(sent).toEqual([]);
  });
});
