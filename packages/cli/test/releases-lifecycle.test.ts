import { describe, expect, it } from 'vitest';
import { configuredEnv, runCli, TOKEN, type CliRun } from './support/run-cli.js';

const BASE_URL = 'https://probara.test';
const RELEASES = `${BASE_URL}/api/v1/projects/PRB/error-monitoring/releases`;
const NOW = new Date('2026-11-28T10:00:00Z');

interface Sent {
  url: string;
  method: string | undefined;
  body: unknown;
}

function release(overrides: Record<string, unknown> = {}) {
  return {
    version: 'shop@1.4.2',
    status: 'open',
    ref: null,
    url: null,
    dateCreated: NOW.getTime(),
    dateReleased: null,
    firstEventAt: null,
    lastEventAt: null,
    newIssueCount: 0,
    eventCount: 0,
    ...overrides,
  };
}

function fakeFetch(status: number, body: unknown) {
  const sent: Sent[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: input instanceof Request ? input.url : input.toString(),
      method: init?.method,
      body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as unknown,
    });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { fetch, sent };
}

async function releases(args: readonly string[], fetch?: typeof globalThis.fetch): Promise<CliRun> {
  const result = await runCli(['releases', ...args], {
    env: configuredEnv(BASE_URL),
    now: () => NOW,
    ...(fetch === undefined ? {} : { fetch }),
  });
  expect(result.stdout + result.stderr).not.toContain(TOKEN);
  return result;
}

describe('probara releases new <version>', () => {
  it('creates the release with its ref, url and release time, and logs the issues its commits resolved', async () => {
    const { fetch, sent } = fakeFetch(201, {
      ...release({ ref: 'a1b2c3d', dateReleased: NOW.getTime() }),
      resolvedIssues: [{ ulid: '01KC0000000000000000000E01', displayId: 'ERR-1' }],
    });

    const result = await releases(
      ['new', 'shop@1.4.2', '--ref', 'a1b2c3d', '--url', 'https://ci.example.com/1', '--finalize'],
      fetch,
    );

    expect(result.exitCode).toBe(0);
    expect(sent).toEqual([
      {
        url: RELEASES,
        method: 'POST',
        body: {
          version: 'shop@1.4.2',
          ref: 'a1b2c3d',
          url: 'https://ci.example.com/1',
          dateReleased: NOW.getTime(),
        },
      },
    ]);
    expect(result.stderr).toContain('Created release shop@1.4.2');
    expect(result.stderr).toContain('Resolved ERR-1');
  });

  it('says a release that already exists exists, and exits 0', async () => {
    const { fetch } = fakeFetch(200, { ...release(), resolvedIssues: [] });

    const result = await releases(['new', 'shop@1.4.2', '--json'], fetch);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain('Release shop@1.4.2 already exists');
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'recorded',
      release: { version: 'shop@1.4.2' },
    });
  });

  it('applies --ref, --url and --finalize to a release that already exists', async () => {
    const { fetch, sent } = fakeFetch(200, {
      ...release({ ref: 'a1b2c3d', dateReleased: NOW.getTime() }),
      resolvedIssues: [],
    });

    const result = await releases(['new', 'shop@1.4.2', '--ref', 'a1b2c3d', '--finalize'], fetch);

    expect(result.exitCode).toBe(0);
    expect(sent).toEqual([
      {
        url: RELEASES,
        method: 'POST',
        body: { version: 'shop@1.4.2', ref: 'a1b2c3d', dateReleased: NOW.getTime() },
      },
      {
        url: `${RELEASES}/shop%401.4.2`,
        method: 'PATCH',
        body: { ref: 'a1b2c3d', dateReleased: NOW.getTime() },
      },
    ]);
    expect(result.stderr).toContain('Release shop@1.4.2 already exists');
    expect(result.stderr).toContain('Updated release shop@1.4.2: ref, dateReleased');
  });

  it('sends nothing more for a release that already exists when no field was given', async () => {
    const { fetch, sent } = fakeFetch(200, { ...release(), resolvedIssues: [] });

    await releases(['new', 'shop@1.4.2'], fetch);

    expect(sent.map(({ method }) => method)).toEqual(['POST']);
  });

  it('prints the body of a dry run and sends nothing', async () => {
    const { fetch, sent } = fakeFetch(201, release());

    const result = await releases(
      ['new', 'shop@1.4.2', '--released', '2026-11-27T09:00:00Z', '--dry-run'],
      fetch,
    );

    expect(result.exitCode).toBe(0);
    expect(sent).toEqual([]);
    expect(JSON.parse(result.stdout)).toEqual({
      version: 'shop@1.4.2',
      dateReleased: Date.parse('2026-11-27T09:00:00Z'),
    });
  });

  it('exits 1 with the reason when Probara refuses the version, and 2 without a version', async () => {
    const { fetch } = fakeFetch(422, {
      error: { code: 'validation_failed', message: 'a release name cannot contain a slash' },
    });

    const refused = await releases(['new', 'shop/1.4.2'], fetch);
    const missing = await releases(['new'], fetch);

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain('Could not create release shop/1.4.2');
    expect(missing.exitCode).toBe(2);
  });
});

describe('probara releases finalize, archive and restore <version>', () => {
  it('finalizes the release now unless --released says when', async () => {
    const now = fakeFetch(200, release({ dateReleased: NOW.getTime() }));
    const given = fakeFetch(200, release({ dateReleased: 1_795_000_000_000 }));

    const finalized = await releases(['finalize', 'shop@1.4.2'], now.fetch);
    await releases(['finalize', 'shop@1.4.2', '--released', '1795000000'], given.fetch);

    expect(finalized.exitCode).toBe(0);
    expect(finalized.stderr).toContain('Finalized release shop@1.4.2');
    expect(now.sent).toEqual([
      { url: `${RELEASES}/shop%401.4.2`, method: 'PATCH', body: { dateReleased: NOW.getTime() } },
    ]);
    expect(given.sent[0]?.body).toEqual({ dateReleased: 1_795_000_000_000 });
  });

  it('archives and restores the release', async () => {
    const archive = fakeFetch(200, release({ status: 'archived' }));
    const restore = fakeFetch(200, release());

    const archived = await releases(['archive', 'shop@1.4.2'], archive.fetch);
    const restored = await releases(['restore', 'shop@1.4.2'], restore.fetch);

    expect([archived.exitCode, restored.exitCode]).toEqual([0, 0]);
    expect(archive.sent).toEqual([
      { url: `${RELEASES}/shop%401.4.2`, method: 'PATCH', body: { status: 'archived' } },
    ]);
    expect(restore.sent[0]?.body).toEqual({ status: 'open' });
    expect(archived.stderr).toContain('Archived release shop@1.4.2');
    expect(restored.stderr).toContain('Restored release shop@1.4.2');
  });
});
