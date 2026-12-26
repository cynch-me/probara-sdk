import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import type { Logger } from './logger.js';
import { ProbaraApiError } from './client.js';
import {
  findSnapReferenceBuild,
  SnapBuildNotFound,
  waitForSnapBuild,
  type SnapReferenceLookup,
  type WaitSnapOptions,
} from './snap-wait.js';

const TOKEN = 'probara_live_S3CRETtoken';
const BASE_URL = 'https://app.probara.test';
const BUILDS = `${BASE_URL}/api/v1/projects/SHOP/snap/builds`;
const ULID = '01J9Z3K4M5N6P7Q8R9S0T1V2B1';
const BUILD_URL = `${BASE_URL}/projects/SHOP/snap/${ULID}`;
const COMMIT = 'a'.repeat(40);
const ENV = { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'SHOP', PROBARA_BASE_URL: BASE_URL };
const COUNTS = { pending: 0, added: 0, removed: 0, unchanged: 3, changed: 0, error: 0 };

type Build = Record<string, unknown>;

function build(fields: Build = {}): Build {
  return {
    ulid: ULID,
    number: 4,
    name: 'default',
    commit: COMMIT,
    jobStatus: 'progress',
    conclusion: null,
    reviewStatus: null,
    errorCode: null,
    diffCounts: COUNTS,
    screenshotCount: 3,
    url: BUILD_URL,
    ciNonce: null,
    ...fields,
  };
}

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * A Snap API in memory: `builds` are listed newest first by their filters, and each read of a build
 * answers the next of `states` (the last one again once they run out). The clock moves only when
 * the wait sleeps.
 */
function setup(builds: Build[], states: Build[] = [], options: Partial<WaitSnapOptions> = {}) {
  const urls: string[] = [];
  const sleeps: number[] = [];
  const lines: string[] = [];
  let clock = Date.parse('2026-11-22T10:00:00Z');
  let reads = 0;
  const logger: Logger = {
    debug: (message) => lines.push(`debug: ${message}`),
    info: (message) => lines.push(`info: ${message}`),
    warn: (message) => lines.push(`warn: ${message}`),
    error: (message) => lines.push(`error: ${message}`),
  };
  const fetchImpl: typeof fetch = (input) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    urls.push(`${url.pathname}${url.search}`);
    if (url.href.startsWith(`${BUILDS}?`)) {
      const items = builds.filter((candidate) =>
        [...url.searchParams].every(
          ([name, value]) => name === 'pageSize' || String(candidate[name]) === value,
        ),
      );
      return Promise.resolve(
        json(200, { items: items.slice(0, 1), page: 1, pageSize: 1, total: items.length }),
      );
    }
    const found = builds.find((candidate) =>
      url.pathname.endsWith(`/${String(candidate['ulid'])}`),
    );
    if (found === undefined) {
      return Promise.resolve(json(404, { error: { code: 'not_found', message: 'no such build' } }));
    }
    const state = states[Math.min(reads, states.length - 1)] ?? found;
    reads += 1;
    return Promise.resolve(json(200, state));
  };
  const wait = () =>
    waitForSnapBuild({
      env: ENV,
      cwd: tmpdir(),
      fetch: fetchImpl,
      random: () => 0,
      logger,
      now: () => new Date(clock),
      sleep: (ms: number) => {
        sleeps.push(ms);
        clock += ms;
        return Promise.resolve();
      },
      ...options,
    });
  return {
    wait,
    urls,
    sleeps,
    lines,
    loud: () => lines.filter((line) => !line.startsWith('debug: ')),
  };
}

const complete = (fields: Build = {}) =>
  build({ jobStatus: 'complete', conclusion: 'no-changes', ...fields });

describe('waitForSnapBuild', () => {
  it('reads the build of --build every interval until it is complete', async () => {
    const { wait, urls, sleeps, loud } = setup([build()], [build(), build(), complete()], {
      buildUlid: ULID,
    });

    const summary = await wait();

    expect(summary).toEqual({ status: 'complete', build: complete(), unacceptedChanges: false });
    expect(urls).toEqual(Array(3).fill(`/api/v1/projects/SHOP/snap/builds/${ULID}`));
    expect(sleeps).toEqual([5000, 5000]);
    expect(loud()).toEqual([
      `info: Waiting for the Snap build #4: ${BUILD_URL}`,
      `info: The Snap build #4 is complete: no visual changes: ${BUILD_URL}`,
    ]);
  });

  it('finds the build by its name and the nonce that was set, then reads it', async () => {
    const named = { name: 'mobile', ciNonce: 'nightly-7' };
    const { wait, urls } = setup([build(named)], [complete(named)], {
      nonce: 'nightly-7',
      buildName: 'mobile',
    });

    const summary = await wait();

    expect(summary.status).toBe('complete');
    expect(urls).toEqual([
      '/api/v1/projects/SHOP/snap/builds?name=mobile&ciNonce=nightly-7&pageSize=1',
      `/api/v1/projects/SHOP/snap/builds/${ULID}`,
    ]);
  });

  it('finds the build by the nonce of the CI, else by the commit and the name of a build sent without one', async () => {
    const github = { ...ENV, GITHUB_ACTIONS: 'true', GITHUB_SHA: COMMIT, GITHUB_RUN_ID: '9876' };
    const sharded = setup([build({ ciNonce: '9876-1' })], [complete()], { env: github });
    const whole = setup([build()], [complete()], { env: github });

    expect((await sharded.wait()).status).toBe('complete');
    expect((await whole.wait()).status).toBe('complete');

    expect(sharded.urls[0]).toBe(
      '/api/v1/projects/SHOP/snap/builds?name=default&ciNonce=9876-1&pageSize=1',
    );
    expect(whole.urls).toEqual([
      '/api/v1/projects/SHOP/snap/builds?name=default&ciNonce=9876-1&pageSize=1',
      `/api/v1/projects/SHOP/snap/builds?name=default&commit=${COMMIT}&pageSize=1`,
      `/api/v1/projects/SHOP/snap/builds/${ULID}`,
    ]);
  });

  it('finds the build by PROBARA_COMMIT and the name outside a CI that gives a nonce', async () => {
    const { wait, urls } = setup([build({ commit: 'b'.repeat(40) })], [complete()], {
      env: { ...ENV, PROBARA_COMMIT: 'B'.repeat(40) },
    });

    expect((await wait()).status).toBe('complete');
    expect(urls[0]).toBe(
      `/api/v1/projects/SHOP/snap/builds?name=default&commit=${'b'.repeat(40)}&pageSize=1`,
    );
  });

  it('says whether a complete build has changes its review did not accept', async () => {
    const changes = {
      conclusion: 'changes-detected',
      diffCounts: { ...COUNTS, changed: 2, added: 1 },
    };
    const outcomes = [];
    for (const reviewStatus of [null, 'rejected', 'accepted']) {
      const { wait, loud } = setup([build()], [complete({ ...changes, reviewStatus })], {
        buildUlid: ULID,
      });
      const summary = await wait();
      outcomes.push([summary.unacceptedChanges, loud().at(-1)]);
    }

    expect(outcomes).toEqual([
      [
        true,
        `info: The Snap build #4 is complete: 2 changed, 1 added, 0 removed, waiting for review: ${BUILD_URL}`,
      ],
      [true, `info: The Snap build #4 is complete: changes rejected: ${BUILD_URL}`],
      [false, `info: The Snap build #4 is complete: changes accepted: ${BUILD_URL}`],
    ]);
  });

  it('passes a reference build with changes unless its review rejected them', async () => {
    const reference = {
      type: 'reference',
      conclusion: 'changes-detected',
      diffCounts: { ...COUNTS, added: 3 },
    };
    const outcomes = [];
    for (const reviewStatus of [null, 'rejected']) {
      const { wait, loud } = setup([build()], [complete({ ...reference, reviewStatus })], {
        buildUlid: ULID,
      });
      const summary = await wait();
      outcomes.push([summary.unacceptedChanges, loud().at(-1)]);
    }

    expect(outcomes).toEqual([
      [
        false,
        `info: The Snap build #4 is complete: reference build, 0 changed, 3 added, 0 removed: ${BUILD_URL}`,
      ],
      [true, `info: The Snap build #4 is complete: changes rejected: ${BUILD_URL}`],
    ]);
  });

  it('stops at a build that ended with an error or expired', async () => {
    const failed = setup([build()], [build({ jobStatus: 'error', errorCode: 'diff_failed' })], {
      buildUlid: ULID,
    });
    const expired = setup([build()], [build({ jobStatus: 'expired' })], { buildUlid: ULID });

    expect((await failed.wait()).status).toBe('error');
    expect((await expired.wait()).status).toBe('expired');
    expect(failed.loud()).toEqual([
      `error: The Snap build #4 ended with an error (diff_failed): ${BUILD_URL}`,
    ]);
    expect(expired.loud()).toEqual([
      `error: The Snap build #4 expired before every screenshot arrived: ${BUILD_URL}`,
    ]);
  });

  it('gives up once the timeout passes, its last sleep cut to what is left', async () => {
    const { wait, sleeps, loud } = setup([build()], [], { buildUlid: ULID, waitTimeoutMs: 12_000 });

    const summary = await wait();

    expect(summary).toEqual({ status: 'timeout', build: build() });
    expect(sleeps).toEqual([5000, 5000, 2000]);
    expect(loud().at(-1)).toBe(
      `error: Gave up waiting for the Snap build #4 after 12 seconds: it is still progress: ${BUILD_URL}`,
    );
  });

  it('waits 15 minutes by default', async () => {
    const { wait, sleeps } = setup([build()], [], { buildUlid: ULID });

    expect((await wait()).status).toBe('timeout');
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(15 * 60 * 1000);
  });

  it('fails without waiting when no build matches, or Probara refuses the build', async () => {
    const noNonce = setup([build()], [], { nonce: 'nightly-7' });
    const noBuild = setup([], [], { buildUlid: ULID });
    const nothing = setup([], []);

    const byNonce = await noNonce.wait();
    const byUlid = await noBuild.wait();
    const unknown = await nothing.wait();

    expect(byNonce).toEqual({
      status: 'failed',
      error: { message: 'no Snap build named "default" has the nonce "nightly-7"' },
    });
    expect(noNonce.urls).toEqual([
      '/api/v1/projects/SHOP/snap/builds?name=default&ciNonce=nightly-7&pageSize=1',
    ]);
    expect(byUlid).toMatchObject({ status: 'failed', error: { status: 404, code: 'not_found' } });
    expect(unknown).toEqual({
      status: 'failed',
      error: {
        message:
          'no build names the Snap build: pass its ULID, or a nonce, or set PROBARA_COMMIT to the commit it is of',
      },
    });
    expect(nothing.urls).toEqual([]);
    expect(noNonce.loud()).toEqual([
      'error: Could not wait for the Snap build: no Snap build named "default" has the nonce "nightly-7"',
    ]);
  });

  it('reads no endpoint but the list of builds and the build, and says what a refused token lacks', async () => {
    const urls: string[] = [];
    const { wait, loud } = setup([], [], {
      nonce: 'nightly-7',
      fetch: (input) => {
        urls.push(new URL(input).pathname);
        return Promise.resolve(
          json(403, {
            error: {
              code: 'forbidden',
              message: 'an app token may only make the calls of its scopes',
            },
          }),
        );
      },
    });

    expect(await wait()).toMatchObject({
      status: 'failed',
      error: { status: 403, code: 'forbidden' },
    });
    expect(urls).toEqual(['/api/v1/projects/SHOP/snap/builds']);
    expect(loud()).toEqual([
      'error: Could not wait for the Snap build: Probara answered 403 forbidden: an app token may only make the calls of its scopes: PROBARA_API_TOKEN must be allowed to read the Snap builds of SHOP: an app token needs the Test reporting scope, any other token the access to the project',
    ]);
  });

  it('finds the build by PROBARA_SNAP_NONCE and PROBARA_SNAP_BUILD_NAME, and by a commit that was set', async () => {
    const variables = { PROBARA_SNAP_NONCE: 'nightly-7', PROBARA_SNAP_BUILD_NAME: 'mobile' };
    const byVariable = setup([build({ name: 'mobile', ciNonce: 'nightly-7' })], [complete()], {
      env: { ...ENV, ...variables },
    });
    expect((await byVariable.wait()).status).toBe('complete');
    expect(byVariable.urls[0]).toBe(
      '/api/v1/projects/SHOP/snap/builds?name=mobile&ciNonce=nightly-7&pageSize=1',
    );

    const byCommit = setup([build()], [complete()], {
      env: { ...ENV, PROBARA_COMMIT: 'b'.repeat(40) },
      commit: COMMIT,
    });
    expect((await byCommit.wait()).status).toBe('complete');
    expect(byCommit.urls[0]).toBe(
      `/api/v1/projects/SHOP/snap/builds?name=default&commit=${COMMIT}&pageSize=1`,
    );
  });

  it('says that a skipped build took no screenshots', async () => {
    const skipped = setup([build()], [{ ...complete(), type: 'skipped' }], { buildUlid: ULID });

    expect(await skipped.wait()).toMatchObject({ status: 'complete', unacceptedChanges: false });
    expect(skipped.lines.join('\n')).toContain('is complete: skipped, without screenshots');
  });

  it('sends nothing while reporting is off, and never logs the token', async () => {
    const off = setup([build()], [], {
      buildUlid: ULID,
      env: { ...ENV, PROBARA_ENABLED: 'false' },
    });

    expect(await off.wait()).toEqual({ status: 'disabled' });
    expect(off.urls).toEqual([]);
    expect(off.lines.join('\n')).not.toContain(TOKEN);
  });
});

describe('findSnapReferenceBuild', () => {
  type Client = Parameters<typeof findSnapReferenceBuild>[0];
  const refused = (status: number, code: string) =>
    new ProbaraApiError(`HTTP ${status}`, { status, code, retryable: false });

  async function asked(
    lookup: SnapReferenceLookup,
    env: Record<string, string> = {},
    error?: Error,
  ) {
    const queries: unknown[] = [];
    const client = {
      getSnapReferenceBuild: (projectId: string, query: unknown) => {
        queries.push([projectId, query]);
        return error === undefined ? Promise.resolve(build()) : Promise.reject(error);
      },
    } as unknown as Client;
    const outcome = await findSnapReferenceBuild(client, 'SHOP', lookup, env).catch(
      (thrown: unknown) => thrown,
    );
    return { queries, outcome };
  }

  it('asks for the name and the mode, and for the branch only when given', async () => {
    const plain = await asked({});
    expect(plain.outcome).toMatchObject({ ulid: ULID });
    expect(plain.queries).toEqual([['SHOP', { name: 'default', mode: 'ci' }]]);
    expect((await asked({}, { PROBARA_SNAP_BUILD_NAME: 'web' })).queries).toEqual([
      ['SHOP', { name: 'web', mode: 'ci' }],
    ]);
    expect(
      (await asked({ buildName: 'live', branch: 'release/*', mode: 'monitoring' })).queries,
    ).toEqual([['SHOP', { name: 'live', mode: 'monitoring', branch: 'release/*' }]]);
  });

  it('says which name, branch and mode have no baseline, and passes the other errors on', async () => {
    const missing = refused(404, 'not_found');
    const message = async (lookup: SnapReferenceLookup) =>
      ((await asked(lookup, {}, missing)).outcome as Error).message;
    expect((await asked({}, {}, missing)).outcome).toBeInstanceOf(SnapBuildNotFound);
    expect(await message({})).toBe(
      'no Snap build named "default" can be the baseline of the base branch of the project (mode ci)',
    );
    expect(await message({ buildName: 'web', branch: 'release/*' })).toBe(
      'no Snap build named "web" can be the baseline of the branch release/* (mode ci)',
    );
    expect(await message({ mode: 'monitoring' })).toBe(
      'no Snap build named "default" can be the baseline of any branch (mode monitoring)',
    );
    const invalid = refused(422, 'validation_failed');
    expect((await asked({ branch: '[' }, {}, invalid)).outcome).toBe(invalid);
  });
});
