import { describe, expect, it } from 'vitest';
import { configuredEnv, runCli, TOKEN, type CliRun } from './support/run-cli.js';

const BASE_URL = 'https://probara.test';
const ENDPOINT = `${BASE_URL}/api/v1/projects/PRB/error-monitoring/releases/shop%401.4.2/deploys`;

interface Sent {
  url: string;
  method: string | undefined;
  authorization: string | null;
  body: unknown;
}

type Answer = { status: number; body?: unknown };

/** A fetch that answers `answers` in turn (the last one again once they run out). */
function fakeFetch(answers: readonly Answer[] = [created()]) {
  const sent: Sent[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: input instanceof Request ? input.url : input.toString(),
      method: init?.method,
      authorization: new Headers(init?.headers).get('authorization'),
      body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as unknown,
    });
    const answer = answers[Math.min(sent.length, answers.length) - 1] ?? created();
    return Promise.resolve(
      new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { fetch, sent };
}

function created(
  resolvedIssues: { ulid: string; displayId: string }[] = [
    { ulid: '01KC0000000000000000000E01', displayId: 'ERR-1' },
    { ulid: '01KC0000000000000000000E02', displayId: 'ERR-2' },
  ],
): Answer {
  return {
    status: 201,
    body: {
      ulid: '01KC00000000000000000DEP01',
      version: 'shop@1.4.2',
      environment: 'production',
      name: null,
      url: null,
      dateStarted: null,
      dateFinished: null,
      deployedAt: 1_795_860_000_000,
      createdAt: 1_795_860_000_000,
      resolvedIssues,
    },
  };
}

async function deploy(
  args: readonly string[],
  options: { fetch?: typeof globalThis.fetch; env?: Record<string, string | undefined> } = {},
): Promise<CliRun> {
  const result = await runCli(['releases', 'deploys', ...args], {
    env: options.env ?? configuredEnv(BASE_URL),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  expect(result.stdout + result.stderr).not.toContain(TOKEN);
  return result;
}

describe('probara releases deploys <version> new', () => {
  it('records a deploy of the release to the environment, and logs the issues it resolved', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await deploy(['shop@1.4.2', 'new', '-e', 'production'], { fetch });

    expect(result.exitCode).toBe(0);
    expect(sent).toEqual([
      {
        url: ENDPOINT,
        method: 'POST',
        authorization: `Bearer ${TOKEN}`,
        body: { environment: 'production' },
      },
    ]);
    expect(result.stderr).toContain(
      '[probara] Recorded the deploy of release shop@1.4.2 to production',
    );
    expect(result.stderr).toContain('[probara] Resolved ERR-1, ERR-2');
  });

  it('sends the name, the URL and the times, an ISO 8601 time or unix seconds, in milliseconds', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await deploy(
      [
        'shop@1.4.2',
        'new',
        '--environment',
        'staging',
        '--name',
        'Deploy #42',
        '--url',
        'https://ci.example.com/deploys/42',
        '--started',
        '2026-11-28T10:00:00Z',
        '--finished',
        '1795860300',
      ],
      { fetch },
    );

    expect(result.exitCode).toBe(0);
    expect(sent[0]?.body).toEqual({
      environment: 'staging',
      name: 'Deploy #42',
      url: 'https://ci.example.com/deploys/42',
      dateStarted: Date.parse('2026-11-28T10:00:00Z'),
      dateFinished: 1_795_860_300_000,
    });
  });

  it('reads an ISO 8601 time with an offset', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await deploy(
      ['shop@1.4.2', 'new', '-e', 'production', '--started', '2026-11-28T07:00:00-03:00'],
      { fetch },
    );

    expect(result.exitCode).toBe(0);
    expect(sent[0]?.body).toEqual({
      environment: 'production',
      dateStarted: Date.parse('2026-11-28T10:00:00Z'),
    });
  });

  it('logs no resolved issue when the deploy resolved none', async () => {
    const { fetch } = fakeFetch([created([])]);

    const result = await deploy(['shop@1.4.2', 'new', '-e', 'production'], { fetch });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain('Resolved');
  });

  it('prints the deploy and the resolved issues as JSON with --json', async () => {
    const { fetch } = fakeFetch();

    const result = await deploy(['shop@1.4.2', 'new', '-e', 'production', '--json'], { fetch });

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      status: 'recorded',
      release: 'shop@1.4.2',
      deploy: expect.objectContaining({
        ulid: '01KC00000000000000000DEP01',
        environment: 'production',
      }) as unknown,
      resolvedIssues: [
        { ulid: '01KC0000000000000000000E01', displayId: 'ERR-1' },
        { ulid: '01KC0000000000000000000E02', displayId: 'ERR-2' },
      ],
    });
  });

  it('sends to the project of --project', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await deploy(['shop@1.4.2', 'new', '-e', 'production', '--project', 'WEB'], {
      fetch,
    });

    expect(result.exitCode).toBe(0);
    expect(sent[0]?.url).toBe(
      `${BASE_URL}/api/v1/projects/WEB/error-monitoring/releases/shop%401.4.2/deploys`,
    );
  });
});

describe('probara releases deploys answers', () => {
  it('fails (1) with the code Probara refuses the deploy with, and prints it with --json', async () => {
    const { fetch, sent } = fakeFetch([
      { status: 404, body: { error: { code: 'not_found', message: 'Project not found' } } },
    ]);

    const result = await deploy(['shop@1.4.2', 'new', '-e', 'production', '--json'], { fetch });

    expect(result.exitCode).toBe(1);
    expect(sent).toHaveLength(1);
    expect(result.stderr).toContain(
      'Could not record the deploy of release shop@1.4.2: Probara answered 404 not_found: Project not found',
    );
    expect(JSON.parse(result.stdout)).toEqual({
      status: 'failed',
      release: 'shop@1.4.2',
      error: 'Probara answered 404 not_found: Project not found',
    });
  });

  it('retries a 503, then reports what the next attempt recorded', async () => {
    const { fetch, sent } = fakeFetch([{ status: 503 }, created([])]);

    const result = await deploy(['shop@1.4.2', 'new', '-e', 'production'], { fetch });

    expect(result.exitCode).toBe(0);
    expect(sent).toHaveLength(2);
    expect(result.stderr).toContain('attempt 1 of 5, got 503; retrying in 1000 ms');
  });
});

describe('probara releases deploys --dry-run and disabled', () => {
  it('prints the body and sends nothing, without a token', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await deploy(
      ['shop@1.4.2', 'new', '-e', 'production', '--name', 'Deploy #42', '--dry-run'],
      { fetch, env: {} },
    );

    expect(result.exitCode).toBe(0);
    expect(sent).toEqual([]);
    expect(JSON.parse(result.stdout)).toEqual({ environment: 'production', name: 'Deploy #42' });
    expect(result.stderr).toContain(
      'Dry run: a deploy of release shop@1.4.2 to production would be recorded; nothing was sent',
    );
  });

  it('sends nothing when reporting is disabled', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await deploy(['shop@1.4.2', 'new', '-e', 'production', '--json'], {
      fetch,
      env: configuredEnv(BASE_URL, { PROBARA_ENABLED: 'false' }),
    });

    expect(result.exitCode).toBe(0);
    expect(sent).toEqual([]);
    expect(JSON.parse(result.stdout)).toEqual({ status: 'disabled' });
  });

  it('is a usage error (2) without a token unless it is a dry run', async () => {
    const { fetch, sent } = fakeFetch();

    const result = await deploy(['shop@1.4.2', 'new', '-e', 'production'], { fetch, env: {} });

    expect(result.exitCode).toBe(2);
    expect(sent).toEqual([]);
  });
});

describe('probara releases deploys usage', () => {
  it.each([
    ['no version', [], 'Give the release version'],
    ['an option instead of the version', ['-e', 'production'], 'Give the release version'],
    ['no action', ['shop@1.4.2'], 'Unknown command "releases deploys shop@1.4.2"'],
    [
      'an unknown action',
      ['shop@1.4.2', 'list', '-e', 'production'],
      'Unknown command "releases deploys shop@1.4.2 list"',
    ],
    ['no --environment', ['shop@1.4.2', 'new'], '--environment is required'],
    ['an empty --environment', ['shop@1.4.2', 'new', '-e', ' '], '--environment is required'],
    [
      'a --started that is not a time',
      ['shop@1.4.2', 'new', '-e', 'production', '--started', 'yesterday'],
      '--started takes an ISO 8601 time, such as 2026-11-28T10:00:00Z, or unix seconds, not "yesterday"',
    ],
    [
      'a --finished without a time zone',
      ['shop@1.4.2', 'new', '-e', 'production', '--finished', '2026-11-28T10:00:00'],
      '--finished takes an ISO 8601 time',
    ],
    [
      'a --started after --finished',
      [
        'shop@1.4.2',
        'new',
        '-e',
        'production',
        '--started',
        '2026-11-28T10:05:00Z',
        '--finished',
        '2026-11-28T10:00:00Z',
      ],
      '--started must not be after --finished',
    ],
    [
      'a second positional',
      ['shop@1.4.2', 'new', 'extra', '-e', 'production'],
      'Unexpected argument "extra"',
    ],
  ])('is a usage error (2) with %s, and sends nothing', async (_name, args, message) => {
    const { fetch, sent } = fakeFetch();

    const result = await deploy(args, { fetch });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(message);
    expect(sent).toEqual([]);
  });

  it('keeps -e to this command: the run commands refuse it', async () => {
    const result = await runCli(['run', 'create', '-e', 'production'], {
      env: configuredEnv(BASE_URL),
    });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Unknown option '-e'");
  });
});

describe('probara releases deploys --help', () => {
  it('shows the help of the command, with or without the version', async () => {
    const bare = await runCli(['releases', 'deploys', '--help']);
    const full = await runCli(['releases', 'deploys', 'shop@1.4.2', 'new', '--help']);

    expect(bare.exitCode).toBe(0);
    expect(bare.stdout).toContain('Usage: probara releases deploys <version> new [options]');
    expect(bare.stdout).toMatch(/^ {2}-e, --environment <name> +Environment the release was/m);
    expect(bare.stdout).toMatch(/^ {2}--started <time> +/m);
    expect(bare.stdout).toMatch(/^ {2}--finished <time> +/m);
    expect(full).toEqual(bare);
  });

  it('is listed by the releases group with set-commits', async () => {
    const result = await runCli(['releases', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^ {2}set-commits +Tell Probara which commits/m);
    expect(result.stdout).toMatch(/^ {2}deploys <version> new +Record a deploy of a release/m);
  });
});
