import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GITHUB_REQUEST_TOKEN,
  startFakeProbara,
  type FakeProbara,
  type FakeSnapJob,
} from './fake-probara.js';

let fake: FakeProbara;

beforeEach(async () => {
  fake = await startFakeProbara({ customFields: ['Browser'] });
});

afterEach(async () => {
  await fake.close();
});

async function post(path: string, body: unknown, method = 'POST') {
  const response = await fetch(`${fake.baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const pays = {
  automationKey: 'cart.spec.ts > pays',
  title: 'pays',
  status: 'passed',
  steps: [{ action: 'Pay', status: 'passed' }],
  case: { fields: { priority: 'high', browser: 'chromium', Sevrity: 'x' } },
};

describe('the fake Probara', () => {
  it('refuses a report the server refuses, naming the field, and records nothing', async () => {
    const refused = await post('/api/v1/projects/PRB/reports', {
      run: { name: 'Nightly' },
      results: [{ ...pays, parameters: { a: '1', ' a ': '2' } }],
    });

    expect(refused.status).toBe(422);
    expect(refused.body).toEqual({
      error: {
        code: 'validation_failed',
        message: 'results[0].parameters. a : repeats another name once trimmed',
      },
    });
    expect(fake.runs()).toEqual([]);
  });

  it('lists the result statuses, refuses a report with an unknown one, and warns about a hidden one', async () => {
    await fake.close();
    fake = await startFakeProbara({
      statuses: [
        { slug: 'known_issue', outcome: 'none' },
        { slug: 'old_status', outcome: 'failure', visible: false },
      ],
    });
    const report = (status: string) =>
      post('/api/v1/projects/PRB/reports', {
        run: { name: 'Nightly' },
        results: [{ ...pays, status, case: undefined }],
      });
    const listed = await fetch(`${fake.baseUrl}/api/v1/projects/PRB/result-statuses`);

    const { items } = (await listed.json()) as { items: { slug: string; visible: boolean }[] };
    expect(items.map(({ slug, visible }) => [slug, visible])).toEqual([
      ['passed', true],
      ['failed', true],
      ['skipped', true],
      ['blocked', true],
      ['invalid', true],
      ['known_issue', true],
      ['old_status', false],
    ]);
    expect(await report('nope')).toMatchObject({
      status: 422,
      body: { error: { message: 'Unknown result status "nope"' } },
    });
    expect(await report('known_issue')).not.toHaveProperty('body.warnings');
    expect(await report('old_status')).toMatchObject({
      status: 201,
      body: { warnings: ['The result status "old_status" is hidden'] },
    });
  });

  it('groups the reports of one GitHub Actions run attempt into one run, which only a person closes for good', async () => {
    const source = { provider: 'github_actions', repository: 'acme/shop', ciRunId: '9' };
    const shard = (key: string, attempt?: number) => ({
      run: {
        name: 'CI #4',
        source: attempt === undefined ? source : { ...source, ciRunAttempt: attempt },
      },
      results: [{ ...pays, automationKey: key }],
    });
    const first = await post('/api/v1/projects/PRB/reports', shard('a'));
    const second = await post('/api/v1/projects/PRB/reports', shard('b', 1));
    const retry = await post('/api/v1/projects/PRB/reports', shard('c', 2));

    const runOf = (reply: { body: Record<string, unknown> }) =>
      (reply.body.run as { ulid: string }).ulid;
    expect(runOf(second)).toBe(runOf(first));
    expect(runOf(retry)).not.toBe(runOf(first));
    expect(fake.run(runOf(first))?.results).toHaveLength(2);

    const close = await post('/api/v1/projects/PRB/reports', {
      run: { name: 'CI #4', source },
      results: [],
      options: { close: true },
    });
    expect(close.status).toBe(201);
    expect(close.body.run).toMatchObject({ ulid: runOf(first), state: 'closed' });

    const again = await post('/api/v1/projects/PRB/reports', {
      run: { name: 'CI #4', source },
      results: [],
      options: { close: true },
    });
    expect(again.status).toBe(409);

    const next = await post('/api/v1/projects/PRB/reports', {
      ...shard('d'),
      options: { close: true },
    });
    expect(next.status).toBe(201);
    expect(next.body.run).toMatchObject({ ulid: runOf(first), state: 'closed' });
    // The next chunk of that job names the run by its ULID.
    const byUlid = { ...shard('e'), run: { ulid: runOf(first) } };
    const chunk = await post('/api/v1/projects/PRB/reports', byUlid);
    expect(chunk.body.run).toMatchObject({ ulid: runOf(first), state: 'open' });
    expect(fake.run(runOf(first))?.results).toHaveLength(4);

    await post(`/api/v1/runs/${runOf(first)}/close`, {});
    expect((await post('/api/v1/projects/PRB/reports', byUlid)).status).toBe(409);
    const late = await post('/api/v1/projects/PRB/reports', shard('f'));
    expect(late.status).toBe(409);
    expect(late.body).toEqual({
      error: {
        code: 'ci_run_closed',
        message: 'The run of this CI run is closed',
        details: { runUlid: runOf(first) },
      },
    });
  });

  it('refuses a report without results unless it closes its run', async () => {
    const empty = await post('/api/v1/projects/PRB/reports', { run: { name: 'N' }, results: [] });
    expect(empty.status).toBe(422);
  });

  it('applies the case of the entry that creates it, and warns about the fields it cannot resolve', async () => {
    const report = { run: { name: 'Nightly', environment: 'staging' }, results: [pays, pays] };
    const created = await post('/api/v1/projects/PRB/reports', report);

    expect(created.status).toBe(201);
    expect(created.body.warnings).toEqual(['Unknown field "Sevrity" was skipped']);
    expect(fake.createdCases()).toEqual([
      { projectId: 'PRB', automationKey: 'cart.spec.ts > pays', title: 'pays', case: pays.case },
    ]);
    expect(fake.runs()[0]?.created).toEqual(report.run);
  });

  it('commits a file to a reported step, and refuses a stepIndex that names none', async () => {
    const { body } = await post('/api/v1/projects/PRB/reports', {
      run: { name: 'Nightly' },
      results: [pays],
    });
    const run = body.run as { ulid: string };
    const [result] = body.results as { resultUlid: string }[];
    const path = `/api/v1/runs/${run.ulid}/results/${result?.resultUlid ?? ''}/attachments`;
    const item = { ulid: '01J9Z3K4M5N6P7Q8R9S0T1V2W3', position: 0, stepIndex: 0 };

    expect((await post(path, { attachments: [item] }, 'PATCH')).status).toBe(200);
    expect((await post(path, { attachments: [{ ...item, stepIndex: 1 }] }, 'PATCH')).body).toEqual({
      error: { code: 'validation_failed', message: 'stepIndex 1 is not a step of this result' },
    });
  });

  it('assigns the failed results of a report to its members in turn, and counts the emails that match none', async () => {
    await fake.close();
    fake = await startFakeProbara({ members: ['ana@example.com', 'bo@example.com'] });
    const failed = (key: string) => ({ automationKey: key, title: key, status: 'failed' });
    const { body } = await post('/api/v1/projects/PRB/reports', {
      run: { name: 'Nightly' },
      results: [failed('a'), { ...failed('b'), status: 'passed' }, failed('c'), failed('d')],
      options: { assignFailedTo: ['Ana@example.com', 'nobody@example.com', 'bo@example.com'] },
    });

    expect(body.warnings).toEqual([
      'assignFailedTo: 1 of 3 emails did not match a member who can be assigned in this project',
    ]);
    const run = (body.run as { ulid: string }).ulid;
    expect(fake.assignments()).toEqual([
      { runUlid: run, automationKey: 'a', email: 'ana@example.com' },
      { runUlid: run, automationKey: 'c', email: 'bo@example.com' },
      { runUlid: run, automationKey: 'd', email: 'ana@example.com' },
    ]);
    expect(fake.reports()[0]?.options?.assignFailedTo).toEqual([
      'Ana@example.com',
      'nobody@example.com',
      'bo@example.com',
    ]);
  });

  it('answers a Gherkin sync with the outcome of each scenario, and records every request', async () => {
    const path = '/api/v1/projects/PRB/gherkin-sync';
    const scenario = {
      automationKey: 'features/pay.feature > Checkout > Pay',
      name: 'Pay',
      line: 3,
      tags: [],
      steps: [{ keyword: 'Given', text: 'a cart' }],
    };
    const sync = (steps: unknown[]) => ({
      scope: ['features/**/*.feature'],
      features: [
        {
          path: 'features/pay.feature',
          name: 'Checkout',
          tags: [],
          scenarios: [{ ...scenario, steps }],
        },
      ],
    });
    const summary = (counts: Partial<Record<string, number>>) => ({
      created: 0,
      updated: 0,
      moved: 0,
      restored: 0,
      archived: 0,
      unchanged: 0,
      ...counts,
    });

    const first = await post(path, sync(scenario.steps));
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      dryRun: false,
      summary: summary({ created: 1 }),
      cases: [
        {
          action: 'created',
          automationKey: scenario.automationKey,
          previousAutomationKey: null,
          caseDisplayId: 'PRB-1',
          path: 'features/pay.feature',
          line: 3,
        },
      ],
    });
    const again = await post(path, sync(scenario.steps));
    expect(again.body).toMatchObject({ summary: summary({ unchanged: 1 }) });
    const edited = await post(path, sync([{ keyword: 'Given', text: 'a cart with a book' }]));
    expect(edited.body).toMatchObject({ summary: summary({ updated: 1 }) });

    expect(fake.gherkinSyncs()).toEqual([
      sync(scenario.steps),
      sync(scenario.steps),
      sync([{ keyword: 'Given', text: 'a cart with a book' }]),
    ]);
    expect(fake.requestsTo('gherkinSync')).toHaveLength(3);
  });

  it('answers a dry run with the outcome and writes nothing', async () => {
    const path = '/api/v1/projects/PRB/gherkin-sync';
    const body = {
      scope: ['features/**/*.feature'],
      features: [
        {
          path: 'features/pay.feature',
          name: 'Checkout',
          tags: [],
          scenarios: [
            {
              automationKey: 'features/pay.feature > Checkout > Pay',
              name: 'Pay',
              line: 3,
              tags: [],
              steps: [{ keyword: 'Given', text: 'a cart' }],
            },
          ],
        },
      ],
    };

    const dry = await post(path, { ...body, dryRun: true });
    expect(dry.body).toMatchObject({
      dryRun: true,
      summary: { created: 1 },
      cases: [{ action: 'created', caseUlid: null, caseDisplayId: null, line: 3 }],
    });
    const real = await post(path, body);
    expect(real.body).toMatchObject({ dryRun: false, summary: { created: 1 } });
  });

  it('refuses a sync whose two scenarios share an automation key, with nothing written', async () => {
    const path = '/api/v1/projects/PRB/gherkin-sync';
    const scenario = {
      automationKey: 'features/pay.feature > Checkout > Pay',
      name: 'Pay',
      line: 3,
      tags: [],
      steps: [{ keyword: 'Given', text: 'a cart' }],
    };
    const body = {
      scope: ['features/**/*.feature'],
      features: [
        {
          path: 'features/pay.feature',
          name: 'Checkout',
          tags: [],
          scenarios: [scenario, scenario],
        },
      ],
    };

    const refused = await post(path, body);
    expect(refused.status).toBe(422);
    expect(refused.body).toEqual({
      error: {
        code: 'validation_failed',
        message: 'two scenarios share the automation key "features/pay.feature > Checkout > Pay"',
      },
    });
    expect(fake.gherkinSyncs()).toHaveLength(1);
    const { features } = body;
    const once = { ...body, features: [{ ...features[0], scenarios: [scenario] }] };
    expect(await post(path, once)).toMatchObject({
      status: 200,
      body: { summary: { created: 1 } },
    });
  });

  it('serves the cases of a seeded run a page at a time, following the cursor', async () => {
    const cases = Array.from({ length: 5 }, (_, index) => ({
      caseDisplayId: `PRB-${index + 1}`,
      automationKey: index === 2 ? null : `cart.test.ts > test ${index + 1}`,
    }));
    const run = fake.seedRun({ cases });
    const pages: unknown[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null ? 'limit=2' : `limit=2&cursor=${cursor}`;
      const response = await fetch(`${fake.baseUrl}/api/v1/runs/${run}/case-keys?${query}`, {
        headers: { authorization: 'Bearer any' },
      });
      const page = (await response.json()) as { items: unknown[]; nextCursor: string | null };
      pages.push(page.items);
      cursor = page.nextCursor;
    } while (cursor !== null);

    const listed = cases.map((entry) => ({ ...entry, parameters: [] }));
    expect(pages).toEqual([listed.slice(0, 2), listed.slice(2, 4), listed.slice(4)]);
    expect(fake.requestsTo('caseKeys')).toHaveLength(3);
  });

  it('knows the cases of a seeded run by their keys: a report matching one creates no case', async () => {
    const run = fake.seedRun({
      cases: [
        { caseDisplayId: 'PRB-3', automationKey: 'cart.spec.ts > pays' },
        { caseDisplayId: 'PRB-4', automationKey: null },
      ],
    });
    const reported = await post('/api/v1/projects/PRB/reports', {
      run: { ulid: run },
      results: [pays, { ...pays, automationKey: 'cart.spec.ts > refunds', title: 'refunds' }],
    });

    expect(reported.body.summary).toEqual({ recorded: 2, created: 1, unmatched: 0 });
    expect(fake.createdCases().map((created) => created.automationKey)).toEqual([
      'cart.spec.ts > refunds',
    ]);
  });

  it('answers the case keys of 50 cases by default, and refuses what the server refuses', async () => {
    const cases = Array.from({ length: 51 }, (_, index) => ({
      caseDisplayId: `PRB-${index + 1}`,
      automationKey: `k${index}`,
    }));
    const run = fake.seedRun({ cases });
    const get = async (
      path: string,
      headers: Record<string, string> = { authorization: 'Bearer x' },
    ) => {
      const response = await fetch(`${fake.baseUrl}${path}`, { headers });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };

    const first = await get(`/api/v1/runs/${run}/case-keys`);
    expect((first.body.items as unknown[]).length).toBe(50);
    expect(first.body.nextCursor).toEqual(expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/));
    expect((await get(`/api/v1/runs/${run}/case-keys`, {})).status).toBe(401);
    expect((await get('/api/v1/runs/01KRN00000000000000000000Z/case-keys')).status).toBe(404);
    expect((await get(`/api/v1/runs/${run}/case-keys?limit=201`)).status).toBe(422);
    expect((await get(`/api/v1/runs/${run}/case-keys?cursor=nope`)).status).toBe(422);
    expect((await get(`/api/v1/runs/${fake.seedRun()}/case-keys`)).body).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('answers each case key with its parameters by name and value, an empty list without them', async () => {
    const run = fake.seedRun({
      cases: [
        { caseDisplayId: 'PRB-1', automationKey: 'k1', parameters: { browser: 'chromium' } },
        { caseDisplayId: 'PRB-2', automationKey: null },
      ],
    });

    const response = await fetch(`${fake.baseUrl}/api/v1/runs/${run}/case-keys`, {
      headers: { authorization: 'Bearer x' },
    });

    expect(await response.json()).toEqual({
      items: [
        {
          caseDisplayId: 'PRB-1',
          automationKey: 'k1',
          parameters: [{ name: 'browser', value: 'chromium' }],
        },
        { caseDisplayId: 'PRB-2', automationKey: null, parameters: [] },
      ],
      nextCursor: null,
    });
  });
});

describe('the stability routes of the fake Probara', () => {
  const quarantined = (name: string) => ({
    caseDisplayId: 'PRB-1',
    automationKey: name,
    title: name,
    parameters: null,
    status: 'flaky' as const,
    source: 'automatic' as const,
  });

  it('names the parameters of a quarantined test, and the combinations left out of every one', async () => {
    fake.setStability('PRB', {
      quarantined: [
        { ...quarantined('a'), parameters: { browser: 'chrome' } },
        { ...quarantined('b'), exceptParameters: [{ locale: 'en' }] },
        quarantined('c'),
      ],
    });
    const { body } = await post('/api/v1/projects/PRB/stability/ci-policy', {});
    const [a, b, c] = (body as { quarantined: object[] }).quarantined;
    expect(a).toMatchObject({ parameterNames: ['browser'], parameters: { browser: 'chrome' } });
    expect(a).not.toHaveProperty('exceptParameters');
    expect(b).toMatchObject({ parameterNames: ['locale'], exceptParameters: [{ locale: 'en' }] });
    expect(c).toMatchObject({ parameterNames: [], parameters: null, exceptParameters: [] });
  });

  it('answers the policy of a project and its known tests, a page at a time', async () => {
    fake.setStability('PRB', {
      quarantined: [quarantined('a'), quarantined('b')],
      knownTests: [{ caseDisplayId: 'PRB-1', automationKey: 'a' }],
      pageSize: 1,
    });
    const path = '/api/v1/projects/PRB/stability/ci-policy';
    const first = await post(path, {});
    expect(first.body).toMatchObject({
      quarantineEnabled: true,
      quarantined: [{ automationKey: 'a' }],
      nextCursor: expect.any(String) as string,
    });
    const second = await post(path, { cursor: first.body.nextCursor });
    expect(second.body).toMatchObject({ quarantined: [{ automationKey: 'b' }], nextCursor: null });
    const known = await fetch(`${fake.baseUrl}/api/v1/projects/PRB/stability/ci-known-tests`);
    expect(await known.json()).toEqual({
      items: [{ caseDisplayId: 'PRB-1', automationKey: 'a' }],
      nextCursor: null,
    });
  });

  it('quarantines nothing by its rules in a run it does not have', async () => {
    fake.setStability('PRB', { quarantined: [quarantined('a')] });
    const { body } = await post('/api/v1/projects/PRB/stability/ci-policy', {
      runUlid: '01J8Z0000000000000000000R9',
    });
    expect(body).toMatchObject({ quarantineEnabled: true, quarantined: [] });
  });

  it('quarantines a test of one repository for the results of that repository alone', async () => {
    fake.setStability('PRB', {
      quarantined: [{ ...quarantined('a'), repository: 'acme/shop' }, quarantined('b')],
    });
    const keys = async (body: object) => {
      const answer = await post('/api/v1/projects/PRB/stability/ci-policy', body);
      return answer.body.quarantined;
    };
    expect(await keys({ repository: 'acme/shop' })).toMatchObject([
      quarantined('a'),
      quarantined('b'),
    ]);
    expect(await keys({ repository: 'acme/web' })).toMatchObject([quarantined('b')]);
  });

  it('lists the cases of the results a run recorded', async () => {
    fake.setStability('PRB', { quarantined: [quarantined('a')] });
    const { body } = await post('/api/v1/projects/PRB/reports', {
      run: { name: 'Run' },
      results: ['a', 'b', 'b'].map((key) => ({ automationKey: key, title: key, status: 'failed' })),
    });
    const { ulid } = body.run as { ulid: string };
    const keys = await fetch(`${fake.baseUrl}/api/v1/runs/${ulid}/case-keys`, {
      headers: { authorization: 'Bearer any' },
    });
    expect(await keys.json()).toMatchObject({
      items: [
        { caseDisplayId: quarantined('a').caseDisplayId, automationKey: 'a' },
        { caseDisplayId: 'PRB-101', automationKey: 'b' },
      ],
    });
  });

  it('has quarantine off for a project nobody set up', async () => {
    const { body } = await post('/api/v1/projects/NEW/stability/ci-policy', {});
    expect(body).toMatchObject({ quarantineEnabled: false, quarantined: [], nextCursor: null });
  });
});

describe('the Snap routes of the fake Probara', () => {
  const COMMIT = 'a'.repeat(40);
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  const SHA = createHash('sha256').update(PNG).digest('hex');
  const BUILDS = '/api/v1/projects/PRB/snap/builds';

  async function put(path: string, body: Buffer, contentType = 'image/png') {
    const response = await fetch(`${fake.baseUrl}${path}`, {
      method: 'PUT',
      headers: { 'content-type': contentType },
      body: new Uint8Array(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  async function created(extra: Record<string, unknown> = {}) {
    const answer = await post(BUILDS, {
      commit: COMMIT,
      branch: 'feat/cart',
      files: [{ sha256: SHA }],
      ...extra,
    });
    const build = answer.body['build'] as { ulid: string; number: number; url: string };
    return { ...answer, build, shardUlid: answer.body['shardUlid'] as string };
  }

  it('creates a build, names the digests it does not hold, stores a PNG and finalizes the shard', async () => {
    const { status, body, build, shardUlid } = await created();

    expect(status).toBe(201);
    expect(body['missingFiles']).toEqual([SHA]);
    expect(build).toMatchObject({
      number: 1,
      name: 'default',
      commit: COMMIT,
      branch: 'feat/cart',
      jobStatus: 'pending',
      url: `${fake.baseUrl}/projects/PRB/snap/${build.ulid}`,
    });

    const stored = await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG);
    expect(stored).toEqual({ status: 200, body: { sha256: SHA, stored: true } });
    expect((await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG)).body).toEqual({
      sha256: SHA,
      stored: false,
    });
    expect(fake.snapFiles()).toEqual([SHA]);

    const screenshots = [{ name: 'home', sha256: SHA, browser: 'chromium' }];
    const finalize = `${BUILDS}/${build.ulid}/shards/${shardUlid}:finalize`;
    const finalized = await post(finalize, { screenshots });
    expect(finalized.status).toBe(200);
    expect(finalized.body).toMatchObject({ jobStatus: 'progress', screenshotCount: 1 });
    expect((await post(finalize, { screenshots })).status).toBe(200);
    expect((await post(finalize, { screenshots: [{ name: 'other', sha256: SHA }] })).status).toBe(
      409,
    );
    expect(fake.snapBuilds()).toMatchObject([
      { number: 1, projectId: 'PRB', jobStatus: 'progress', screenshots },
    ]);

    const read = await fetch(`${fake.baseUrl}${BUILDS}/${build.ulid}`);
    expect(await read.json()).toMatchObject({ ulid: build.ulid, shardsFinalized: 1 });
  });

  it('reads the width and the height of an uploaded PNG from its header, as Probara does', async () => {
    const { build } = await created();

    await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG);

    expect(fake.requestsTo('snapUploadFile').map((request) => request.body)).toMatchObject([
      { type: 'image/png', sha256: SHA, width: 1, height: 1 },
    ]);
  });

  it('takes an image of each type, a trace and a text, and refuses any other body', async () => {
    const image = (...parts: (string | number[])[]) =>
      Buffer.concat(parts.map((part) => Buffer.from(part as string)));
    const accepted: [string, Buffer][] = [
      ['image/png', PNG],
      ['image/jpeg', image([0xff, 0xd8, 0xff, 0xe0])],
      ['image/gif', image('GIF89a')],
      ['image/webp', image('RIFF0000WEBPVP8 ')],
      ['image/avif', image([0, 0, 0, 16], 'ftypavif', [0, 0, 0, 0])],
      ['application/zip', image('PK', [3, 4])],
      ['application/yaml', image('- main')],
      ['text/plain; charset=utf-8', image('home')],
    ];
    const digestOf = (body: Buffer) => createHash('sha256').update(body).digest('hex');
    const { build } = await created();
    const send = (body: Buffer, type: string, digest = digestOf(body)) =>
      put(`${BUILDS}/${build.ulid}/files/${digest}`, body, type);

    for (const [type, body] of accepted) expect((await send(body, type)).status).toBe(200);
    expect(fake.snapFiles()).toHaveLength(accepted.length);

    const refusals: [string, string, Buffer][] = [
      ['content_signature_mismatch', 'image/png', image('not a png')],
      ['content_signature_mismatch', 'image/svg+xml', image('<svg/>')],
      ['content_signature_mismatch', 'text/plain', image([0xff, 0xfe, 0x41])],
      ['content_signature_mismatch', 'text/plain', image([0x41, 0, 0x42])],
    ];
    for (const [reason, type, body] of refusals) {
      expect((await send(body, type)).body).toMatchObject({
        error: { code: 'validation_failed', details: { reason } },
      });
    }
    expect(await send(image('GIF87a'), 'image/gif', SHA)).toMatchObject({
      status: 422,
      body: { error: { details: { reason: 'sha256_mismatch' } } },
    });
    expect(fake.snapFiles()).toHaveLength(accepted.length);
  });

  it('refuses to finalize a shard whose files it does not hold, naming them', async () => {
    const { build, shardUlid } = await created();
    const finalize = `${BUILDS}/${build.ulid}/shards/${shardUlid}:finalize`;
    const body = { screenshots: [{ name: 'home', sha256: SHA }] };

    expect(await post(finalize, body)).toMatchObject({
      status: 409,
      body: { error: { code: 'conflict', details: { missingFiles: [SHA] } } },
    });

    await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG);
    fake.forgetSnapFile(SHA);
    expect((await post(finalize, body)).status).toBe(409);
  });

  it('joins the shards of one nonce into one build, finalized by its last shard', async () => {
    const shard = (index: number) =>
      created({ ciNonce: '9876-1', shard: { index, total: 2 }, name: 'e2e' });
    const first = await shard(0);
    const again = await shard(0);
    const second = await shard(1);

    expect(again.shardUlid).toBe(first.shardUlid);
    expect(second.build.ulid).toBe(first.build.ulid);
    expect(second.shardUlid).not.toBe(first.shardUlid);
    expect((await created({ shard: { index: 0, total: 2 } })).status).toBe(422);
    expect(
      (await created({ ciNonce: '9876-1', shard: { index: 0, total: 3 }, name: 'e2e' })).status,
    ).toBe(409);

    await put(`${BUILDS}/${first.build.ulid}/files/${SHA}`, PNG);
    const finalize = (shardUlid: string, name: string) =>
      post(`${BUILDS}/${first.build.ulid}/shards/${shardUlid}:finalize`, {
        screenshots: [{ name, sha256: SHA }],
      });
    expect((await finalize(first.shardUlid, 'home')).body).toMatchObject({
      jobStatus: 'pending',
      shardsFinalized: 1,
    });
    expect((await finalize(second.shardUlid, 'home')).status).toBe(422);
    expect((await finalize(second.shardUlid, 'cart')).body).toMatchObject({
      jobStatus: 'progress',
      shardsFinalized: 2,
      screenshotCount: 2,
    });
  });

  it('finalizes a nonce build without a shard total only when asked', async () => {
    const { build, shardUlid } = await created({ ciNonce: 'pipeline-7' });
    const whole = `${BUILDS}/${build.ulid}:finalize`;

    expect((await post(whole, {})).status).toBe(409);
    await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG);
    const shard = await post(`${BUILDS}/${build.ulid}/shards/${shardUlid}:finalize`, {
      screenshots: [{ name: 'home', sha256: SHA }],
    });
    expect(shard.body).toMatchObject({ jobStatus: 'pending' });
    expect((await post(whole, {})).body).toMatchObject({ jobStatus: 'progress' });

    const plain = await created();
    expect((await post(`${BUILDS}/${plain.build.ulid}:finalize`, {})).status).toBe(422);
  });

  it('finalizes a build whose only finalized shard holds no screenshot', async () => {
    const { build, shardUlid } = await created({ ciNonce: 'pipeline-8', files: [] });
    await post(`${BUILDS}/${build.ulid}/shards/${shardUlid}:finalize`, { screenshots: [] });

    const whole = await post(`${BUILDS}/${build.ulid}:finalize`, {});

    expect(whole.status).toBe(200);
    expect(whole.body).toMatchObject({ jobStatus: 'progress', screenshotCount: 0 });
  });

  it('finalizes the build of a name and a nonce, once a shard of it is finalized', async () => {
    const byNonce = `${BUILDS}:finalize`;
    const unknown = await post(byNonce, { ciNonce: 'pipeline-9' });
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({
      error: { code: 'not_found', message: 'no snap build has this name and CI nonce' },
    });

    const first = await created({ ciNonce: 'pipeline-9', files: [] });
    const second = await created({ ciNonce: 'pipeline-9', files: [] });
    expect(second.build.ulid).toBe(first.build.ulid);
    expect(second.shardUlid).not.toBe(first.shardUlid);
    const early = await post(byNonce, { ciNonce: 'pipeline-9' });
    expect(early.status).toBe(409);
    expect(early.body).toEqual({
      error: {
        code: 'conflict',
        message: 'finalize at least one shard before finalizing the build',
      },
    });

    await post(`${BUILDS}/${first.build.ulid}/shards/${first.shardUlid}:finalize`, {
      screenshots: [],
    });
    expect((await post(byNonce, { ciNonce: 'pipeline-9', name: 'mobile' })).status).toBe(404);
    const finalized = await post(byNonce, { ciNonce: ' pipeline-9 ', name: 'default' });
    expect(finalized.status).toBe(200);
    expect(finalized.body).toMatchObject({ ulid: first.build.ulid, jobStatus: 'progress' });
    const again = await post(byNonce, { ciNonce: 'pipeline-9' });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(finalized.body);
    expect(fake.requestsTo('snapFinalizeBuildByNonce')).toHaveLength(5);
  });

  it('refuses to finalize by nonce a build with a shard total, or without a nonce to look for', async () => {
    const byNonce = `${BUILDS}:finalize`;
    await created({ ciNonce: 'pipeline-10', shard: { index: 0, total: 2 } });

    const sharded = await post(byNonce, { ciNonce: 'pipeline-10' });
    expect(sharded.status).toBe(422);
    expect(sharded.body).toMatchObject({
      error: {
        code: 'validation_failed',
        message: 'this build is finalized when its shards are finalized',
      },
    });
    expect((await post(byNonce, {})).status).toBe(422);
    expect((await post(byNonce, { ciNonce: '  ' })).status).toBe(422);
    expect((await post(byNonce, { ciNonce: 'pipeline-10', name: 'two\nlines' })).status).toBe(422);
  });

  it('refuses a shard beyond the screenshot allowance and fails its build', async () => {
    await fake.close();
    fake = await startFakeProbara({ snapScreenshotAllowance: 1 });
    const { build, shardUlid } = await created();
    await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG);

    const refused = await post(`${BUILDS}/${build.ulid}/shards/${shardUlid}:finalize`, {
      screenshots: [
        { name: 'home', sha256: SHA },
        { name: 'cart', sha256: SHA },
      ],
    });

    expect(refused).toMatchObject({
      status: 409,
      body: { error: { code: 'snap_screenshot_limit_reached' } },
    });
    expect(fake.snapBuilds()).toMatchObject([
      { jobStatus: 'error', errorCode: 'screenshot_limit_reached', screenshots: [] },
    ]);
  });

  it('refuses screenshot metadata the Snap API refuses, and records the metadata it accepts', async () => {
    const { build, shardUlid } = await created();
    await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG);
    const finalize = (screenshots: unknown[]) =>
      post(`${BUILDS}/${build.ulid}/shards/${shardUlid}:finalize`, { screenshots });
    const tool = { name: '@probara/core', version: '0.8.0' };
    const full = {
      name: 'home',
      sha256: SHA,
      kind: 'image',
      repeat: 0,
      trace: SHA,
      diff: 'relaxed',
      description: 'Home',
      tags: ['smoke'],
      locale: 'es-CO',
      mediaType: 'screen',
      document: { width: 1280, height: 4000 },
      viewport: { width: 1280, height: 720 },
      story: { id: 'home--default', play: false },
      browserVersion: '131.0',
      url: 'https://shop.test/',
      sdk: tool,
      automationLibrary: { name: '@playwright/test', version: '1.50.0' },
      test: {
        automationKey: 'a',
        line: 3,
        column: 1,
        retry: 0,
        retries: 2,
        annotations: [{ type: 'issue', description: 'SHOP-9' }],
        tags: ['@smoke'],
      },
    };
    const refusals: [string, Record<string, unknown>][] = [
      ['screenshots[0].url: Invalid', { url: 'about:blank' }],
      ['screenshots[0].url: Invalid', { url: `https://shop.test/${'x'.repeat(2048)}` }],
      ['screenshots[0].browserVersion: Invalid', { browserVersion: ' ' }],
      ['screenshots[0].sdk: Invalid', { sdk: { name: '@probara/core' } }],
      [
        'screenshots[0].automationLibrary: Invalid',
        { automationLibrary: { name: '', version: '1' } },
      ],
      ['screenshots[0].test.line: Invalid', { test: { ...full.test, line: 0 } }],
      ['screenshots[0].test.column: Invalid', { test: { ...full.test, column: 1.5 } }],
      ['screenshots[0].test.retries: Invalid', { test: { ...full.test, retries: -1 } }],
      [
        'screenshots[0].test.annotations: Invalid',
        { test: { ...full.test, annotations: Array.from({ length: 21 }, () => ({ type: 'a' })) } },
      ],
      ['screenshots[0].test.tags: Invalid', { test: { ...full.test, tags: [' '] } }],
      ['screenshots[0].threshold: Invalid', { threshold: 0.2 }],
      [
        'screenshots[0].diff: Invalid',
        { diff: { detectors: [{ colorThreshold: 2, minDiffArea: '4px' }] } },
      ],
      [
        'screenshots[0].diff: Invalid',
        { diff: { detectors: [{ colorThreshold: 0.2, minDiffArea: '4' }] } },
      ],
      [
        'screenshots[0].diff: Invalid',
        { diff: { detectors: [{ colorThreshold: 0.2, minDiffArea: '4px' }], antialiasing: true } },
      ],
      ['screenshots[0].browser: Invalid', { browser: 'b'.repeat(65) }],
      ['screenshots[0].test.automationKey: Invalid', { test: { automationKey: 'k'.repeat(1025) } }],
      ['screenshots[0].test.file: Invalid', { test: { file: 'f'.repeat(1025) } }],
      ['screenshots[0].test.titlePath: Invalid', { test: { titlePath: ['t'.repeat(1025)] } }],
      [
        'screenshots[0].test.caseDisplayIds: Invalid',
        { test: { caseDisplayIds: ['S'.repeat(65)] } },
      ],
      ['screenshots[0].kind: Invalid', { kind: 'video' }],
      ['screenshots[0].parentName: Invalid', { parentName: 'home' }],
      ['screenshots[0].repeat: Invalid', { repeat: 1001 }],
      ['screenshots[0].trace: Invalid', { trace: 'trace.zip' }],
      ['screenshots[0].diff: Invalid', { diff: 'loose' }],
      ['screenshots[0].diff: Invalid', { diff: { detectors: [] } }],
      ['screenshots[0].description: Invalid', { description: 'd'.repeat(2001) }],
      ['screenshots[0].tags: Invalid', { tags: Array.from({ length: 51 }, String) }],
      ['screenshots[0].locale: Invalid', { locale: 'l'.repeat(65) }],
      ['screenshots[0].mediaType: Invalid', { mediaType: 'tv' }],
      ['screenshots[0].document: Invalid', { document: { width: 0, height: 1 } }],
      ['screenshots[0].viewport: Invalid', { viewport: { width: 20001, height: 1 } }],
      ['screenshots[0].story: Invalid', { story: { title: 'Button' } }],
    ];

    for (const [message, change] of refusals) {
      expect(await finalize([{ ...full, ...change }])).toMatchObject({
        status: 422,
        body: { error: { code: 'validation_failed', message } },
      });
    }
    expect((await finalize([full])).status).toBe(200);
    expect(fake.snapBuilds()[0]?.screenshots).toEqual([full]);
  });

  it('charges no ARIA snapshot taken with its image, and names the trace it does not hold', async () => {
    await fake.close();
    fake = await startFakeProbara({ snapScreenshotAllowance: 1 });
    const { build, shardUlid } = await created();
    await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG);
    const finalize = (screenshots: unknown[]) =>
      post(`${BUILDS}/${build.ulid}/shards/${shardUlid}:finalize`, { screenshots });
    const trace = 'e'.repeat(64);

    expect((await finalize([{ name: 'home', sha256: SHA, trace }])).body).toMatchObject({
      error: { details: { missingFiles: [trace] } },
    });
    const image = { name: 'home', sha256: SHA };
    const aria = { ...image, kind: 'aria', parentName: 'home' };
    expect(await finalize([image, aria])).toMatchObject({
      status: 200,
      body: { screenshotCount: 1 },
    });
  });

  it('exchanges the identity of a GitHub Actions job for a token only the Snap routes take', async () => {
    await fake.close();
    fake = await startFakeProbara({
      token: 'pat',
      snapCi: { project: 'PRB', oidc: true, tokenless: true },
    });
    const idToken = async () => {
      const answer = await fetch(`${fake.githubOidcUrl}&audience=${fake.baseUrl}`, {
        headers: { authorization: `Bearer ${FAKE_GITHUB_REQUEST_TOKEN}` },
      });
      return ((await answer.json()) as { value: string }).value;
    };
    const exchange = async (path: string, body: unknown) => {
      const answer = await post(`/api/v1/snap/ci-tokens/${path}`, body);
      return { ...answer, token: String(answer.body['token']) };
    };
    const request = (path: string, token: string, body: unknown) =>
      fetch(`${fake.baseUrl}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const build = { commit: COMMIT, branch: 'feat/cart', files: [] };

    const oidc = await exchange('github-oidc', { token: await idToken(), commit: COMMIT });
    expect(oidc).toMatchObject({ status: 201, body: { projectCode: 'PRB' } });
    expect((await exchange('github-oidc', { token: 'forged', commit: COMMIT })).status).toBe(401);
    expect((await request(BUILDS, oidc.token, build)).status).toBe(201);
    expect((await request(BUILDS, oidc.token, { ...build, commit: 'b'.repeat(40) })).status).toBe(
      403,
    );
    expect((await request('/api/v1/projects/PRB/runs', oidc.token, {})).status).toBe(403);
    expect((await request(BUILDS, 'guess', build)).status).toBe(401);

    const fork = await exchange('github-tokenless', {
      owner: 'acme',
      repository: 'shop',
      runId: '42',
      runAttempt: 1,
      job: 'e2e',
      commit: COMMIT,
      branch: 'feat/cart',
      pullRequestNumber: 7,
    });
    expect(fork.status).toBe(201);
    const forked = { ...build, pullRequestNumber: 7, ciNonce: '42-1' };
    expect((await request(BUILDS, fork.token, forked)).status).toBe(201);
    for (const change of [
      { ciNonce: 'mine' },
      { headCommit: 'b'.repeat(40) },
      { pullRequestNumber: 8 },
      { branch: 'main' },
      { ciRunId: '43' },
      { mode: 'monitoring' },
    ]) {
      expect(
        await (await request(BUILDS, fork.token, { ...forked, ...change })).json(),
      ).toMatchObject({ error: { code: 'snap_ci_token_mismatch' } });
    }
    const settings = await fetch(`${fake.baseUrl}/api/v1/projects/PRB/snap/settings`, {
      headers: { authorization: `Bearer ${fork.token}` },
    });
    expect(settings.status).toBe(403);
  });

  it('gives the identity of a job the builds of its commit, branch, pull request and run alone', async () => {
    const other = 'b'.repeat(40);
    const signIn = async (job: FakeSnapJob, body: object = {}) => {
      await fake.close();
      fake = await startFakeProbara({ token: 'pat', snapCi: { project: 'PRB', oidc: true, job } });
      const identity = await fetch(`${fake.githubOidcUrl}&audience=${fake.baseUrl}`, {
        headers: { authorization: `Bearer ${FAKE_GITHUB_REQUEST_TOKEN}` },
      });
      const { value } = (await identity.json()) as { value: string };
      return post('/api/v1/snap/ci-tokens/github-oidc', { token: value, commit: COMMIT, ...body });
    };
    const send = async (token: unknown, change: object = {}) => {
      const answer = await fetch(`${fake.baseUrl}${BUILDS}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${String(token)}`, 'content-type': 'application/json' },
        body: JSON.stringify({ commit: COMMIT, branch: 'feat/cart', files: [], ...change }),
      });
      const { error } = (await answer.json()) as { error?: { code: string } };
      return error?.code ?? answer.status;
    };

    const push = await signIn({});
    expect(await send(push.body['token'], { ciRunId: '9876', headCommit: COMMIT })).toBe(201);
    for (const change of [
      { branch: 'main' },
      { pullRequestNumber: 7 },
      { ciRunId: '1' },
      { headCommit: other },
      { mergeQueuePullRequestNumbers: [41] },
    ]) {
      expect(await send(push.body['token'], change), JSON.stringify(change)).toBe(
        'snap_ci_token_mismatch',
      );
    }

    const pull = { event: 'pull_request', pullRequestNumber: 7 };
    const pulled = await signIn(pull, { headCommit: other });
    expect(await send(pulled.body['token'], { headCommit: other, pullRequestNumber: 7 })).toBe(201);
    expect(await signIn(pull, { pullRequestNumber: 8 })).toMatchObject({
      status: 403,
      body: { error: { code: 'snap_pull_request_mismatch' } },
    });
    expect(await signIn({ commit: other })).toMatchObject({
      status: 403,
      body: { error: { code: 'snap_commit_mismatch' } },
    });

    const queue = 'gh-readonly-queue/main/pr-41-abc';
    const queued = await signIn({ event: 'merge_group', branch: queue, pullRequestNumber: 41 });
    const build = { branch: queue, pullRequestNumber: 41, mergeQueuePullRequestNumbers: [41, 42] };
    expect(await send(queued.body['token'], build)).toBe(201);
  });

  it('refuses a CI exchange the project did not turn on', async () => {
    const body = { token: 'x', commit: COMMIT };
    expect(await post('/api/v1/snap/ci-tokens/github-oidc', body)).toMatchObject({
      status: 403,
      body: { error: { code: 'snap_oidc_not_enabled' } },
    });
    expect(await post('/api/v1/snap/ci-tokens/github-tokenless', {})).toMatchObject({
      status: 403,
      body: { error: { code: 'snap_tokenless_unavailable' } },
    });
  });

  it('holds one screenshot per test, name, browser, viewport and color mode', async () => {
    const { build, shardUlid } = await created();
    await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG);
    const finalize = (screenshots: unknown[]) =>
      post(`${BUILDS}/${build.ulid}/shards/${shardUlid}:finalize`, { screenshots });
    const taken = (automationKey: string) => ({
      name: 'home',
      sha256: SHA,
      test: { automationKey, titlePath: [automationKey], retry: 0 },
    });

    expect(await finalize([taken('a'), taken('a')])).toMatchObject({
      status: 422,
      body: { error: { code: 'validation_failed' } },
    });
    expect(await finalize([taken('a'), taken('b')])).toMatchObject({
      status: 200,
      body: { screenshotCount: 2 },
    });
  });

  it('finalizes a shard without screenshots, which counts toward the shard total', async () => {
    const first = await created({ ciNonce: 'run-42', shard: { index: 0, total: 2 } });
    const second = await created({ ciNonce: 'run-42', shard: { index: 1, total: 2 }, files: [] });
    await put(`${BUILDS}/${first.build.ulid}/files/${SHA}`, PNG);

    const empty = await post(`${BUILDS}/${second.build.ulid}/shards/${second.shardUlid}:finalize`, {
      screenshots: [],
    });
    expect(empty).toMatchObject({ status: 200, body: { jobStatus: 'pending' } });

    const last = await post(`${BUILDS}/${first.build.ulid}/shards/${first.shardUlid}:finalize`, {
      screenshots: [{ name: 'home', sha256: SHA }],
    });
    expect(last).toMatchObject({
      status: 200,
      body: { jobStatus: 'progress', screenshotCount: 1 },
    });
    expect(fake.snapBuilds()).toHaveLength(1);
  });

  it('names the option a job of a build does not share with the others', async () => {
    const shared = { ciNonce: 'run-7', headCommit: 'b'.repeat(40), subset: true };
    await created({ ...shared, shard: { index: 0, total: 2 } });

    const other = await created({ ...shared, subset: false, shard: { index: 1, total: 2 } });
    expect(other).toMatchObject({
      status: 409,
      body: {
        error: { code: 'conflict', details: { field: 'subset', stored: true, requested: false } },
      },
    });
    expect((await created({ ...shared, shard: { index: 1, total: 2 } })).status).toBe(201);
    expect(fake.snapBuilds()).toMatchObject([{ options: { subset: true, mode: 'ci' } }]);
  });

  it('answers a skipped build without a shard, and joins it again', async () => {
    const skip = { skipped: true, files: [], ciNonce: 'run-8' };
    for (let job = 0; job < 2; job += 1) {
      expect(await created(skip)).toMatchObject({
        status: 201,
        body: { shardUlid: null, build: { type: 'skipped', jobStatus: 'complete' } },
      });
    }
    expect(fake.snapBuilds()).toHaveLength(1);
    expect((await created({ ciNonce: 'run-8', files: [] })).body).toMatchObject({
      error: { details: { jobStatus: 'complete' } },
    });
    expect((await created({ skipped: true })).status).toBe(422);
  });

  it('answers the Snap settings, the comparisons of a build and their images', async () => {
    const read = (path: string) => fetch(`${fake.baseUrl}/api/v1/projects/PRB/snap/${path}`);
    expect(await (await read('settings')).json()).toMatchObject({
      defaultBaseBranch: null,
      effective: { defaultBaseBranch: 'main' },
    });

    const { build, shardUlid } = await created();
    await put(`${BUILDS}/${build.ulid}/files/${SHA}`, PNG);
    await post(`${BUILDS}/${build.ulid}/shards/${shardUlid}:finalize`, {
      screenshots: [{ name: 'home', sha256: SHA }],
      testReport: { status: 'passed' },
    });
    expect(fake.snapBuilds()[0]?.shards[0]?.testReport).toEqual({ status: 'passed' });
    const mask = Buffer.from('mask');
    fake.compareSnapBuild(build.ulid, [
      { name: 'home', status: 'changed', base: PNG, mask },
      { name: 'gone', status: 'removed', base: PNG },
    ]);

    const page = (await (await read(`builds/${build.ulid}/diffs?limit=1`)).json()) as {
      items: { ulid: string; status: string; compare: { ulid: string } }[];
      nextCursor: string;
    };
    expect(page).toMatchObject({ items: [{ status: 'changed' }], nextCursor: '1' });
    const rest = await read(`builds/${build.ulid}/diffs?cursor=${page.nextCursor}`);
    expect(await rest.json()).toMatchObject({
      items: [{ status: 'removed', compare: null }],
      nextCursor: null,
    });
    const image = await read(
      `builds/${build.ulid}/screenshots/${page.items[0]?.compare.ulid ?? ''}/image`,
    );
    expect(Buffer.from(await image.arrayBuffer())).toEqual(PNG);
    const masked = await read(`builds/${build.ulid}/diffs/${page.items[0]?.ulid ?? ''}/mask`);
    expect(await masked.text()).toBe('mask');
    expect((await read(`builds/${build.ulid}/screenshots/none/image`)).status).toBe(404);
  });

  it('records the parentCommits of a build, and refuses more than 300 or one that is not a full SHA', async () => {
    const parents = ['b'.repeat(40), 'c'.repeat(40)];
    const answer = await created({
      parentCommits: parents,
      ciNonce: 'run-1',
      shard: { index: 0, total: 2 },
    });
    expect(answer.status).toBe(201);
    const joined = await created({ ciNonce: 'run-1', shard: { index: 1, total: 2 } });
    expect(joined.status).toBe(201);
    expect(fake.snapBuilds()).toMatchObject([{ parentCommits: parents }]);
    expect((await created()).status).toBe(201);
    expect(fake.snapBuilds()[1]).toMatchObject({ parentCommits: null });

    const tooMany = await created({
      parentCommits: Array.from({ length: 301 }, () => 'd'.repeat(40)),
    });
    expect(tooMany).toMatchObject({ status: 422, body: { error: { code: 'validation_failed' } } });
    for (const sha of ['D'.repeat(40), 'd'.repeat(39), 7]) {
      expect((await created({ parentCommits: [sha] })).status).toBe(422);
    }
    expect((await created({ parentCommits: 'd'.repeat(40) })).status).toBe(422);
    expect(fake.snapBuilds()).toHaveLength(2);
  });

  it('lists the builds of the filters newest first, with their nonce, and moves one to its conclusion', async () => {
    const builds = '/api/v1/projects/PRB/snap/builds';
    const create = async (body: Record<string, unknown>) =>
      (await post(builds, { commit: 'a'.repeat(40), branch: 'main', files: [], ...body })).body[
        'build'
      ] as { ulid: string };
    const list = async (search: string) =>
      (await (await fetch(`${fake.baseUrl}${builds}${search}`)).json()) as {
        items: Record<string, unknown>[];
        page: number;
        pageSize: number;
        total: number;
      };
    const first = await create({ ciNonce: 'n-1' });
    const second = await create({ name: 'mobile', commit: 'b'.repeat(40) });
    const third = await create({});

    fake.concludeSnapBuild(first.ulid, {
      jobStatus: 'complete',
      conclusion: 'changes-detected',
      reviewStatus: 'accepted',
      diffCounts: { changed: 2 },
    });

    expect((await list('')).items.map((item) => item['ulid'])).toEqual([
      third.ulid,
      second.ulid,
      first.ulid,
    ]);
    expect((await list('?ciNonce=n-1')).items).toMatchObject([
      {
        ulid: first.ulid,
        ciNonce: 'n-1',
        jobStatus: 'complete',
        conclusion: 'changes-detected',
        reviewStatus: 'accepted',
        diffCounts: { added: 0, changed: 2, failure: 0, skipped: 0 },
      },
    ]);
    expect((await list(`?name=mobile&commit=${'b'.repeat(40)}`)).items).toMatchObject([
      { ulid: second.ulid, ciNonce: null, jobStatus: 'pending', conclusion: null },
    ]);
    expect(await list('?name=default&pageSize=1')).toMatchObject({
      items: [{ ulid: third.ulid }],
      page: 1,
      pageSize: 1,
      total: 2,
    });
    expect(
      (await list('?name=default&pageSize=1&page=2')).items.map((item) => item['ulid']),
    ).toEqual([first.ulid]);
    expect(fake.requestsTo('snapListBuilds').map(({ search }) => search)).toEqual([
      '',
      '?ciNonce=n-1',
      `?name=mobile&commit=${'b'.repeat(40)}`,
      '?name=default&pageSize=1',
      '?name=default&pageSize=1&page=2',
    ]);
  });

  it('answers the build the next one is compared with: of a name, a branch or a pattern, and a mode', async () => {
    const sent = async (
      extra: Record<string, unknown>,
      outcome: Partial<Parameters<FakeProbara['concludeSnapBuild']>[1]> = { type: 'reference' },
    ) => {
      const { build } = await created({ branch: 'main', ...extra });
      fake.concludeSnapBuild(build.ulid, { jobStatus: 'complete', ...outcome });
      return build.ulid;
    };
    const asked = async (query = '') => {
      const path = `/api/v1/projects/PRB/snap/reference-build${query}`;
      const answer = await fetch(`${fake.baseUrl}${path}`);
      const body = (await answer.json()) as { ulid?: string; error?: { code: string } };
      return body.ulid ?? [answer.status, body.error?.code];
    };
    const branch = (pattern: string) => `?branch=${encodeURIComponent(pattern)}`;

    const main = await sent({});
    await sent({ subset: true });
    await sent({}, { type: 'reference', reviewStatus: 'rejected' });
    await sent({}, { type: 'reference', jobStatus: 'progress' });
    await sent({}, {});
    const first = await sent({ branch: 'release/1' });
    const nested = await sent({ branch: 'release/2/eu' });
    const accepted = await sent({ branch: 'feat/cart' }, { reviewStatus: 'accepted' });
    const nightly = await sent({ branch: 'nightly', mode: 'monitoring' });
    const mobile = await sent({ name: 'mobile' });

    expect(await asked()).toBe(main);
    expect(await asked('?name=mobile')).toBe(mobile);
    expect(await asked(branch('release/*'))).toBe(first);
    expect(await asked(branch('release/**'))).toBe(nested);
    expect(await asked(branch('{feat,fix}/car?'))).toBe(accepted);
    expect(await asked('?mode=monitoring')).toBe(nightly);
    expect(await asked('?mode=monitoring&branch=main')).toEqual([404, 'not_found']);
    expect(await asked(branch('develop'))).toEqual([404, 'not_found']);
    for (const refused of [
      'release/[12]',
      '!main',
      'a**',
      '{main}',
      '{a{b,c}}',
      '{main',
      'main}',
      ' ',
    ]) {
      expect(await asked(branch(refused)), refused).toEqual([422, 'validation_failed']);
    }
    expect(await asked('?mode=nightly')).toEqual([422, 'validation_failed']);
  });

  it('answers a scripted failure of a Snap route', async () => {
    fake.fail('snapCreateBuild', { status: 503 }, { times: 1 });

    expect((await created()).status).toBe(503);
    expect((await created()).status).toBe(201);
    expect(fake.requestsTo('snapCreateBuild')).toHaveLength(2);
  });
});
