import { describe, expect, it } from 'vitest';
import type { Logger } from './logger.js';
import { finalizeSnapBuildByNonce, type FinalizeSnapOptions } from './snap-finalize.js';

const TOKEN = 'probara_live_S3CRETtoken';
const BASE_URL = 'https://app.probara.test';
const FINALIZE = `${BASE_URL}/api/v1/projects/SHOP/snap/builds:finalize`;
const BUILD_URL = `${BASE_URL}/projects/SHOP/snap/01J9Z3K4M5N6P7Q8R9S0T1V2B4`;
const ENV = { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'SHOP', PROBARA_BASE_URL: BASE_URL };
const BUILD = {
  ulid: '01J9Z3K4M5N6P7Q8R9S0T1V2B1',
  number: 4,
  name: 'default',
  jobStatus: 'progress',
  screenshotCount: 3,
  url: BUILD_URL,
};

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A page of comparisons, each with the screenshot the build holds or none. */
function comparisons(compared: readonly boolean[], nextCursor: string | null = null): Response {
  const items = compared.map((held, index) => ({
    ulid: `diff-${index}`,
    status: held ? 'added' : 'removed',
    base: null,
    compare: held ? { ulid: `shot-${index}` } : null,
  }));
  return json(200, { items, nextCursor });
}

function setup(
  answer: () => Response,
  options: Partial<FinalizeSnapOptions> = {},
  builds: readonly object[] = [],
  unlisted = false,
) {
  const requests: { method: string; url: string; body: unknown; key: string | null }[] = [];
  const lists: string[] = [];
  let pages: Response[] = [];
  const listed: string[] = [];
  const lines: string[] = [];
  const logger: Logger = {
    debug: (message) => lines.push(`debug: ${message}`),
    info: (message) => lines.push(`info: ${message}`),
    warn: (message) => lines.push(`warn: ${message}`),
    error: (message) => lines.push(`error: ${message}`),
  };
  const fetchImpl: typeof fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).pathname.endsWith('/diffs')) {
      lists.push(new URL(url).searchParams.get('cursor') ?? '');
      return Promise.resolve(pages.shift() ?? comparisons([true, true, true]));
    }
    if (init.method === 'GET' && new URL(url).pathname.endsWith('/snap/builds')) {
      const { search, searchParams } = new URL(url);
      listed.push(search);
      if (unlisted)
        return Promise.resolve(json(403, { error: { code: 'forbidden', message: 'no' } }));
      const page = Number(searchParams.get('page') ?? '1');
      const items = builds.slice((page - 1) * 200, page * 200);
      return Promise.resolve(json(200, { items, page, pageSize: 200, total: builds.length }));
    }
    requests.push({
      method: init.method ?? 'GET',
      url,
      body: JSON.parse(init.body as string) as unknown,
      key: new Headers(init.headers).get('idempotency-key'),
    });
    return Promise.resolve(answer());
  };
  const finalize = () =>
    finalizeSnapBuildByNonce({
      env: ENV,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
      random: () => 0,
      logger,
      ...options,
    });
  return {
    finalize,
    requests,
    lists,
    listed,
    answerLists: (...answers: Response[]) => {
      pages = answers;
    },
    lines: { all: lines, loud: () => lines.filter((line) => !line.startsWith('debug: ')) },
  };
}

describe('finalizeSnapBuildByNonce', () => {
  it('finalizes the build of the nonce and logs its page', async () => {
    const { finalize, requests, lines } = setup(() => json(200, BUILD), { nonce: 'run-42' });

    const summary = await finalize();

    expect(summary).toEqual({
      status: 'finalized',
      build: { ulid: BUILD.ulid, number: 4, url: BUILD_URL, jobStatus: 'progress' },
    });
    expect(requests.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      { method: 'POST', url: FINALIZE, body: { ciNonce: 'run-42' } },
    ]);
    expect(requests[0]?.key).toMatch(/\S/);
    expect(lines.loud()).toEqual([
      `info: Finalized the Snap build #4 (3 screenshots): ${BUILD_URL}`,
    ]);
  });

  it('counts every screenshot of the build, the ones Probara does not charge too, and none it lost', async () => {
    const { finalize, lines, lists, answerLists } = setup(
      () => json(200, { ...BUILD, screenshotCount: 1 }),
      { nonce: 'run-42' },
    );
    answerLists(comparisons([true, false, true], 'next'), comparisons([true]));

    await finalize();
    await finalize();

    expect(lists).toEqual(['', 'next', '']);
    expect(lines.loud()).toEqual([
      `info: Finalized the Snap build #4 (3 screenshots): ${BUILD_URL}`,
      `info: Finalized the Snap build #4 (3 screenshots): ${BUILD_URL}`,
    ]);
  });

  it('goes past the first page of builds', async () => {
    const many = Array.from({ length: 201 }, (_, index) => ({
      ...BUILD,
      number: 201 - index,
      name: `b${201 - index}`,
      shardTotal: null,
    }));
    const { finalize, listed } = setup(() => json(200, BUILD), { nonce: 'run-42' }, many);
    expect((await finalize()).builds).toHaveLength(201);
    expect(listed).toHaveLength(2);
  });

  it('fails when it cannot list the builds of the nonce, and finalizes none', async () => {
    const { finalize, lines, requests } = setup(
      () => json(200, BUILD),
      { nonce: 'run-42' },
      [],
      true,
    );
    expect(await finalize()).toMatchObject({
      status: 'failed',
      error: { code: 'forbidden', status: 403 },
    });
    expect(requests).toEqual([]);
    expect(lines.loud()).toEqual([
      expect.stringMatching(
        /^error: Could not finalize the Snap build: the builds of the nonce could not be listed, and any of them would stay open \(give the name of one to finalize it alone\): /,
      ),
    ]);
  });

  it('is finalized without a count when the screenshots cannot be listed', async () => {
    const { finalize, lines, answerLists } = setup(() => json(200, BUILD), { nonce: 'run-42' });
    answerLists(json(403, { error: { code: 'forbidden', message: 'no' } }));

    await expect(finalize()).resolves.toMatchObject({ status: 'finalized' });

    expect(lines.loud()).toEqual([`info: Finalized the Snap build #4: ${BUILD_URL}`]);
  });

  it('names the build, and takes the nonce the CI gives when none is set', async () => {
    const env = { ...ENV, GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' };
    const { finalize, requests } = setup(() => json(200, BUILD), { env, buildName: 'mobile' });

    await finalize();

    expect(requests.map(({ body }) => body)).toEqual([{ name: 'mobile', ciNonce: '4521' }]);

    const variables = { PROBARA_SNAP_BUILD_NAME: 'desktop', PROBARA_SNAP_NONCE: 'nightly-7' };
    const named = setup(() => json(200, BUILD), { env: { ...env, ...variables } });
    await named.finalize();
    expect(named.requests.map(({ body }) => body)).toEqual([
      { name: 'desktop', ciNonce: 'nightly-7' },
    ]);
  });

  it('finalizes every open build of the nonce without a name, the oldest first', async () => {
    const answers = [
      json(200, { ...BUILD, number: 5 }),
      json(409, { error: { code: 'conflict', message: 'finalize at least one shard' } }),
    ];
    const open = { ...BUILD, jobStatus: 'pending', shardTotal: null };
    const { finalize, requests, listed, lines } = setup(
      () => answers.shift() ?? json(500, {}),
      { nonce: 'run-42' },
      [
        { ...open, name: 'ui', number: 7 },
        { ...open, name: 'e2e', number: 6, shardTotal: 3 },
        { ...open, name: 'web', number: 5 },
        { ...open, name: 'default', number: 4, jobStatus: 'progress' },
      ],
    );

    const summary = await finalize();

    expect(listed).toEqual(['?ciNonce=run-42&pageSize=200']);
    expect(requests.map(({ body }) => body)).toEqual([
      { name: 'web', ciNonce: 'run-42' },
      { name: 'ui', ciNonce: 'run-42' },
    ]);
    expect(summary).toMatchObject({
      status: 'failed',
      build: { number: 4 },
      builds: [
        { name: 'default', number: 4 },
        { name: 'web', number: 5 },
      ],
      error: { status: 409 },
    });
    expect(lines.loud()).toEqual([
      `info: The Snap build #4 was already finalized: ${BUILD_URL}`,
      `info: Finalized the Snap build #5 "web" (3 screenshots): ${BUILD_URL}`,
      expect.stringMatching(/^error: Could not finalize the Snap build #7 "ui": .*one shard/),
    ]);
  });

  it('sends nothing without a nonce, saying how to set one', async () => {
    const { finalize, requests, lines } = setup(() => json(200, BUILD));

    const summary = await finalize();

    expect(summary).toMatchObject({ status: 'failed' });
    expect(requests).toEqual([]);
    expect(lines.loud()).toEqual([
      'error: Could not finalize the Snap build: no nonce names the build, and this CI gives none: set PROBARA_SNAP_NONCE to the value its machines sent',
    ]);
  });

  it.each([
    [404, 'not_found', 'no snap build has this name and CI nonce'],
    [409, 'conflict', 'finalize at least one shard before finalizing the build'],
    [422, 'validation_failed', 'this build is finalized when its shards are finalized'],
  ])('reports a %i refusal with what Probara says', async (status, code, message) => {
    const { finalize, lines } = setup(() => json(status, { error: { code, message } }), {
      nonce: 'run-42',
    });

    const summary = await finalize();

    expect(summary).toMatchObject({ status: 'failed', error: { code, status } });
    expect(summary.error?.message).toContain(message);
    expect(lines.loud()).toHaveLength(1);
    expect(lines.loud()[0]).toMatch(/^error: Could not finalize the Snap build: /);
    expect(lines.loud()[0]).toContain(message);
  });

  it('sends nothing while reporting is off, and never logs the token', async () => {
    const off = setup(() => json(200, BUILD), {
      nonce: 'run-42',
      env: { ...ENV, PROBARA_ENABLED: 'false' },
    });
    await expect(off.finalize()).resolves.toEqual({ status: 'disabled' });
    expect(off.requests).toEqual([]);

    const leaking = setup(
      () => json(500, { error: { code: 'internal_error', message: `bad ${TOKEN}` } }),
      { nonce: 'run-42', maxRetries: 0 },
    );
    await expect(leaking.finalize()).resolves.toMatchObject({ status: 'failed' });
    expect(leaking.lines.all.join('\n')).not.toContain(TOKEN);
  });
});
