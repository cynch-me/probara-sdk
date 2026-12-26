import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { CreateSnapBuildRequest, FinalizeSnapShardRequest } from './api.js';
import type { Logger } from './logger.js';
import { sha256Of, uploadSnapScreenshots, type UploadSnapOptions } from './snap.js';
import { VERSION } from './version.js';

const TOKEN = 'probara_live_S3CRETtoken';
const BASE_URL = 'https://app.probara.test';
const COMMIT = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const BUILD = '01J9Z3K4M5N6P7Q8R9S0T1V2B1';
const SHARD = '01J9Z3K4M5N6P7Q8R9S0T1V2S1';
const BUILDS = `${BASE_URL}/api/v1/projects/SHOP/snap/builds`;
const BUILD_URL = `${BASE_URL}/projects/SHOP/snap/01J9Z3K4M5N6P7Q8R9S0T1V2B4`;
const ENV = {
  PROBARA_API_TOKEN: TOKEN,
  PROBARA_PROJECT: 'SHOP',
  PROBARA_BASE_URL: BASE_URL,
  PROBARA_COMMIT: COMMIT,
  PROBARA_BRANCH: 'feat/cart',
};

const NO_BASELINE = 'The Snap build may get no baseline to compare with';

const scratch = mkdtempSync(join(tmpdir(), 'probara-core-snap-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Bytes with a PNG signature; `seed` makes each one a different file. */
function png(seed: number): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]);
}

function json(status: number, payload: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function apiError(status: number, code: string, details?: unknown): Response {
  return json(status, { error: { code, message: `${code} happened`, details } });
}

interface Recorded {
  method: string;
  url: string;
  headers: Headers;
  body: unknown;
}

/**
 * A Snap ingest in memory behind `fetch`: it holds the digests it was given (`held`) and those
 * uploaded, answers a finalize that names one it does not hold with 409 `missingFiles`, and
 * answers `scripted` responses first, by route.
 */
function setup(options: Partial<UploadSnapOptions> = {}, held: readonly string[] = []) {
  const requests: Recorded[] = [];
  const lines: string[] = [];
  const files = new Set(held);
  const scripted: Record<'create' | 'upload' | 'finalize', Response[]> = {
    create: [],
    upload: [],
    finalize: [],
  };
  let inFlight = 0;
  let mostInFlight = 0;
  const logger: Logger = {
    debug: (message) => lines.push(`debug: ${message}`),
    info: (message) => lines.push(`info: ${message}`),
    warn: (message) => lines.push(`warn: ${message}`),
    error: (message) => lines.push(`error: ${message}`),
  };
  const build = (jobStatus: string, screenshotCount: number) => ({
    ulid: BUILD,
    number: 4,
    name: 'default',
    jobStatus,
    screenshotCount,
    url: BUILD_URL,
  });
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init.method ?? 'GET';
    if (url.endsWith('/snap/settings')) return apiError(404, 'not_found');
    const upload = /\/files\/([0-9a-f]{64})$/.exec(url);
    const body: unknown =
      upload === null ? JSON.parse(init.body as string) : await (init.body as Blob).arrayBuffer();
    requests.push({ method, url, headers: new Headers(init.headers), body });
    if (upload !== null) {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      const next = scripted.upload.shift();
      if (next !== undefined) return next;
      const digest = sha256Of(new Uint8Array(body as ArrayBuffer));
      if (digest !== upload[1]) return apiError(422, 'validation_failed');
      files.add(digest);
      return json(200, { sha256: digest, stored: true });
    }
    if (url === BUILDS) {
      const declared = (body as CreateSnapBuildRequest).files.map((file) => file.sha256);
      return (
        scripted.create.shift() ??
        json(201, {
          build: build('pending', 0),
          shardUlid: SHARD,
          missingFiles: declared.filter((digest) => !files.has(digest)),
        })
      );
    }
    const next = scripted.finalize.shift();
    if (next !== undefined) return next;
    const { screenshots } = body as FinalizeSnapShardRequest;
    const missingFiles = screenshots.map((entry) => entry.sha256).filter((sha) => !files.has(sha));
    if (missingFiles.length > 0) return apiError(409, 'conflict', { missingFiles });
    return json(200, build('progress', screenshots.length));
  };
  const upload = (screenshots: UploadSnapOptions['screenshots']) =>
    uploadSnapScreenshots({
      env: ENV,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
      random: () => 0,
      logger,
      cwd: scratch,
      ...options,
      screenshots,
    });
  const to = (route: 'create' | 'upload' | 'finalize') =>
    requests.filter(({ url }) =>
      route === 'create'
        ? url === BUILDS
        : route === 'upload'
          ? url.includes('/files/')
          : url.endsWith(':finalize'),
    );
  const loud = () =>
    lines.filter((line) => !line.startsWith('debug: ') && !line.includes(NO_BASELINE));
  return { upload, requests, to, lines, loud, files, scripted, most: () => mostInFlight };
}

const CORE_SDK = { name: '@probara/core', version: VERSION };
const home = { name: 'home', body: png(1) };
const cart = { name: 'cart', body: png(2) };

function takenBy(
  automationKey: string,
): NonNullable<UploadSnapOptions['screenshots'][number]['test']> {
  return { automationKey, titlePath: [automationKey], retry: 0 };
}

describe('sha256Of', () => {
  it('hashes bytes to the lowercase hex digest the Snap API names files by', () => {
    expect(sha256Of(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Of(png(1))).not.toBe(sha256Of(png(2)));
  });
});

describe('uploadSnapScreenshots', () => {
  it('creates the build, uploads only the files Probara does not hold, and finalizes the shard', async () => {
    const { upload, to, requests } = setup({}, [sha256Of(png(2))]);

    const summary = await upload([
      {
        ...home,
        browser: 'chromium',
        viewport: { width: 1280, height: 720 },
        colorMode: 'dark',
        diff: 'tolerant',
        test: { automationKey: 'k1', caseDisplayIds: ['SHOP-1'], titlePath: ['opens'], retry: 1 },
      },
      cart,
    ]);

    expect(to('create')[0]?.body).toEqual({
      commit: COMMIT,
      branch: 'feat/cart',
      files: [{ sha256: sha256Of(png(1)) }, { sha256: sha256Of(png(2)) }],
    });
    expect(to('upload').map(({ method, url }) => [method, url])).toEqual([
      ['PUT', `${BUILDS}/${BUILD}/files/${sha256Of(png(1))}`],
    ]);
    expect(to('upload')[0]?.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(to('upload')[0]?.body as ArrayBuffer)).toEqual(png(1));
    expect(to('finalize').map(({ url, body }) => [url, body])).toEqual([
      [
        `${BUILDS}/${BUILD}/shards/${SHARD}:finalize`,
        {
          screenshots: [
            {
              name: 'home',
              sha256: sha256Of(png(1)),
              browser: 'chromium',
              viewport: { width: 1280, height: 720 },
              colorMode: 'dark',
              diff: 'tolerant',
              test: {
                automationKey: 'k1',
                caseDisplayIds: ['SHOP-1'],
                titlePath: ['opens'],
                retry: 1,
              },
              sdk: CORE_SDK,
            },
            { name: 'cart', sha256: sha256Of(png(2)), sdk: CORE_SDK },
          ],
        },
      ],
    ]);
    expect(requests).toHaveLength(3);
    expect(
      requests.every(({ headers }) => headers.get('authorization') === `Bearer ${TOKEN}`),
    ).toBe(true);
    expect(summary).toEqual({
      status: 'uploaded',
      build: { ulid: BUILD, number: 4, url: BUILD_URL, jobStatus: 'progress' },
      screenshots: 2,
      files: 1,
    });
  });

  it('sends the metadata of each screenshot: the package that uploads, the automation library, the browser version, the page and the test', async () => {
    const { upload, to } = setup({
      sdk: { name: '@probara/playwright-reporter', version: '1.2.3' },
    });

    await upload([
      {
        ...home,
        browser: 'chromium',
        browserVersion: '131.0.6778.33',
        url: 'https://shop.test/cart?step=2',
        automationLibrary: { name: '@playwright/test', version: '1.50.0' },
        test: {
          automationKey: 'k1',
          titlePath: ['opens'],
          file: 'tests/cart.spec.ts',
          line: 12,
          column: 3,
          retry: 1,
          retries: 2,
          annotations: [
            { type: 'issue', description: 'SHOP-9', file: 'tests/cart.test.ts', line: 14 },
            { type: 'slow' },
          ],
          tags: ['@smoke', '@cart'],
        },
      },
      { ...cart, sdk: { name: '@probara/cli', version: '0.4.0' } },
    ]);

    expect((to('finalize')[0]?.body as FinalizeSnapShardRequest).screenshots).toEqual([
      {
        name: 'home',
        sha256: sha256Of(png(1)),
        browser: 'chromium',
        browserVersion: '131.0.6778.33',
        url: 'https://shop.test/cart?step=2',
        sdk: { name: '@probara/playwright-reporter', version: '1.2.3' },
        automationLibrary: { name: '@playwright/test', version: '1.50.0' },
        test: {
          automationKey: 'k1',
          titlePath: ['opens'],
          file: 'tests/cart.spec.ts',
          line: 12,
          column: 3,
          retry: 1,
          retries: 2,
          annotations: [
            { type: 'issue', description: 'SHOP-9', file: 'tests/cart.test.ts', line: 14 },
            { type: 'slow' },
          ],
          tags: ['@smoke', '@cart'],
        },
      },
      {
        name: 'cart',
        sha256: sha256Of(png(2)),
        sdk: { name: '@probara/cli', version: '0.4.0' },
      },
    ]);
  });

  it('names @probara/core as the package that uploads when the caller names none', async () => {
    const { upload, to } = setup();

    await upload([home]);

    expect((to('finalize')[0]?.body as FinalizeSnapShardRequest).screenshots).toEqual([
      { name: 'home', sha256: sha256Of(png(1)), sdk: CORE_SDK },
    ]);
  });

  it('leaves out the metadata the Snap API would refuse, and still sends the screenshot', async () => {
    const { upload, to } = setup();
    const long = 'x'.repeat(3000);

    const summary = await upload([
      {
        ...home,
        browserVersion: '   ',
        url: 'about:blank',
        automationLibrary: { name: ' cypress ', version: '' },
        sdk: { name: '@probara/cypress-reporter', version: ' 0.3.2 ' },
        test: {
          automationKey: 'k1',
          line: 0,
          column: 2.5,
          retries: -1,
          annotations: [
            { type: ' ', description: 'blank type' },
            { type: 'skip', description: long, file: long, line: 0 },
            ...Array.from({ length: 30 }, (_, index) => ({ type: `a${index}` })),
          ],
          tags: [
            ' ',
            ' @smoke ',
            'y'.repeat(200),
            ...Array.from({ length: 60 }, (_, index) => `t${index}`),
          ],
        },
      },
      { ...cart, url: `https://shop.test/${long}`, browserVersion: 'v'.repeat(80) },
    ]);

    expect(summary.status).toBe('uploaded');
    const [first, second] = (to('finalize')[0]?.body as FinalizeSnapShardRequest).screenshots;
    expect(first).toEqual({
      name: 'home',
      sha256: sha256Of(png(1)),
      sdk: { name: '@probara/cypress-reporter', version: '0.3.2' },
      test: {
        automationKey: 'k1',
        annotations: [
          { type: 'skip', description: 'x'.repeat(2048) },
          ...Array.from({ length: 19 }, (_, index) => ({ type: `a${index}` })),
        ],
        tags: ['@smoke', 'y'.repeat(128), ...Array.from({ length: 48 }, (_, index) => `t${index}`)],
      },
    });
    expect(second).toEqual({
      name: 'cart',
      sha256: sha256Of(png(2)),
      browserVersion: 'v'.repeat(64),
      sdk: CORE_SDK,
    });
  });

  it('prints the build page to the CI output', async () => {
    const { upload, loud } = setup();

    await upload([home, cart]);

    expect(loud()).toEqual([
      `info: Sent 2 screenshots to the Snap build #4 (2 new files): ${BUILD_URL}`,
    ]);
  });

  it('sends the head commit, the base branch, the pull request and the nonce of the CI run', async () => {
    const eventPath = join(scratch, 'event.json');
    writeFileSync(eventPath, JSON.stringify({ pull_request: { head: { sha: HEAD } } }));
    const { upload, to } = setup({
      env: {
        PROBARA_API_TOKEN: TOKEN,
        PROBARA_PROJECT: 'SHOP',
        PROBARA_BASE_URL: BASE_URL,
        GITHUB_ACTIONS: 'true',
        GITHUB_SHA: 'c'.repeat(40),
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_REF: 'refs/pull/17/merge',
        GITHUB_HEAD_REF: 'feat/cart',
        GITHUB_BASE_REF: 'main',
        GITHUB_RUN_ID: '9876',
        GITHUB_RUN_ATTEMPT: '2',
      },
      buildName: 'e2e',
      shard: { index: 0, total: 2 },
      runUlid: '01J9Z3K4M5N6P7Q8R9S0T1V2X9',
    });

    await upload([home]);

    expect(to('create')[0]?.body).toEqual({
      name: 'e2e',
      commit: 'c'.repeat(40),
      headCommit: HEAD,
      branch: 'feat/cart',
      baseBranch: 'main',
      pullRequestNumber: 17,
      ciProvider: 'github-actions',
      ciNonce: '9876-2',
      ciRunId: '9876',
      ciRunAttempt: 2,
      shard: { index: 0, total: 2 },
      runUlid: '01J9Z3K4M5N6P7Q8R9S0T1V2X9',
      files: [{ sha256: sha256Of(png(1)) }],
    });
  });

  it('reads a GitHub merge queue run: the queue branch as is, its base branch and its pull request', async () => {
    const queued = async (base: string, number: number) => {
      const sha = 'd'.repeat(40);
      const branch = `gh-readonly-queue/${base}/pr-${number}-${'e'.repeat(40)}`;
      const { upload, to } = setup({
        env: {
          PROBARA_API_TOKEN: TOKEN,
          PROBARA_PROJECT: 'SHOP',
          PROBARA_BASE_URL: BASE_URL,
          GITHUB_ACTIONS: 'true',
          GITHUB_EVENT_NAME: 'merge_group',
          GITHUB_SHA: sha,
          GITHUB_REF: `refs/heads/${branch}`,
          GITHUB_REF_NAME: branch,
          GITHUB_REF_TYPE: 'branch',
          GITHUB_HEAD_REF: '',
          GITHUB_BASE_REF: '',
        },
      });
      await upload([home]);
      return { body: to('create')[0]?.body, branch, sha };
    };

    const main = await queued('main', 42);
    const release = await queued('release/2.0', 7);

    expect(main.body).toEqual({
      commit: main.sha,
      branch: main.branch,
      baseBranch: 'main',
      pullRequestNumber: 42,
      mergeQueuePullRequestNumbers: [42],
      ciProvider: 'github-actions',
      files: [{ sha256: sha256Of(png(1)) }],
    });
    expect(release.body).toMatchObject({
      branch: release.branch,
      baseBranch: 'release/2.0',
      pullRequestNumber: 7,
    });
  });

  it('sends no nonce of the CI in a run without shards: two jobs of one CI run make a build each', async () => {
    const { upload, to } = setup({
      env: { ...ENV, GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '9876', GITHUB_RUN_ATTEMPT: '2' },
    });

    await upload([home]);

    expect(to('create')[0]?.body).not.toHaveProperty('ciNonce');
    expect(to('create')[0]?.body).not.toHaveProperty('shard');
  });

  it('sends the shard of a sharded run, and refuses one without a nonce before any request', async () => {
    const shard = { index: 1, total: 3 };
    const sharded = setup({ nonce: 'nightly-7', shard });
    await sharded.upload([home]);
    expect(sharded.to('create')[0]?.body).toMatchObject({ ciNonce: 'nightly-7', shard });

    const named = setup({ buildName: 'mobile' });
    await named.upload([home]);
    expect(named.to('create')[0]?.body).toMatchObject({ name: 'mobile' });
    expect(named.to('create')[0]?.body).not.toHaveProperty('shard');

    const overridden = setup({
      env: { ...ENV, GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' },
      nonce: 'mine',
    });
    await overridden.upload([home]);
    expect(overridden.to('create')[0]?.body).toMatchObject({ ciNonce: 'mine' });

    const { upload, requests, loud } = setup({ shard });
    await expect(upload([home])).resolves.toMatchObject({ status: 'failed' });
    expect(requests).toEqual([]);
    expect(loud()).toEqual([
      'error: Could not send the Snap screenshots: a sharded run needs a nonce its shards share, and this CI gives none: set one (PROBARA_SNAP_NONCE in a reporter) to the same value in every shard',
    ]);
  });

  it('uploads the files a finalize answers 409 missingFiles for, and finalizes once more', async () => {
    const { upload, to, scripted } = setup({}, [sha256Of(png(1))]);
    scripted.finalize.push(apiError(409, 'conflict', { missingFiles: [sha256Of(png(1))] }));

    const summary = await upload([home, cart]);

    expect(to('upload').map(({ url }) => url.slice(-64))).toEqual([
      sha256Of(png(2)),
      sha256Of(png(1)),
    ]);
    expect(to('finalize')).toHaveLength(2);
    expect(to('finalize')[1]?.headers.get('idempotency-key')).not.toBe(
      to('finalize')[0]?.headers.get('idempotency-key'),
    );
    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 2, files: 2 });
  });

  it('gives up when the second finalize still misses files', async () => {
    const { upload, to, scripted, loud } = setup();
    const missing = () => apiError(409, 'conflict', { missingFiles: [sha256Of(png(1))] });
    scripted.finalize.push(missing(), missing());

    const summary = await upload([home]);

    expect(to('finalize')).toHaveLength(2);
    expect(summary).toMatchObject({ status: 'failed', error: { code: 'conflict', status: 409 } });
    expect(loud()).toEqual([
      'error: Could not send the Snap screenshots: Probara answered 409 conflict: conflict happened',
    ]);
  });

  it('stops at the screenshot limit of the plan and prints what Probara says', async () => {
    const { upload, to, scripted, loud } = setup();
    scripted.finalize.push(
      json(409, {
        error: {
          code: 'snap_screenshot_limit_reached',
          message: 'The plan allows 5000 Snap screenshots per month',
        },
      }),
    );

    const summary = await upload([home]);

    expect(to('finalize')).toHaveLength(1);
    expect(summary).toEqual({
      status: 'failed',
      screenshots: 0,
      files: 1,
      error: {
        message:
          'Probara answered 409 snap_screenshot_limit_reached: The plan allows 5000 Snap screenshots per month',
        code: 'snap_screenshot_limit_reached',
        status: 409,
      },
    });
    expect(loud()).toEqual([
      'error: Could not send the Snap screenshots: Probara answered 409 snap_screenshot_limit_reached: The plan allows 5000 Snap screenshots per month',
    ]);
  });

  it('retries an upload like any request, and uploads at most `concurrency` files at a time', async () => {
    const { upload, to, scripted, most } = setup({ concurrency: 2 });
    scripted.upload.push(apiError(503, 'internal_error'));
    const many = Array.from({ length: 7 }, (_, index) => ({
      name: `page-${index}`,
      body: png(index),
    }));

    const summary = await upload(many);

    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 7, files: 7 });
    expect(to('upload')).toHaveLength(8);
    expect(most()).toBe(2);
  });

  it('does not finalize when an upload fails for good', async () => {
    const { upload, to, scripted } = setup();
    scripted.upload.push(apiError(422, 'validation_failed'));

    const summary = await upload([home]);

    expect(to('finalize')).toEqual([]);
    expect(summary).toMatchObject({
      status: 'failed',
      screenshots: 0,
      files: 0,
      error: { code: 'validation_failed', status: 422 },
    });
  });

  it('sends what a capture says of itself: kind, parent, repeat, comparison, details and story', async () => {
    const { upload, to, loud } = setup();
    const yaml = new TextEncoder().encode('- main');
    const story = {
      id: 'button--primary',
      title: 'Button',
      name: 'Primary',
      componentFile: 'src/button.tsx',
      tags: ['autodocs'],
      play: false,
      mode: 'dark',
    };
    const diff = {
      detectors: [{ colorThreshold: 0.1, minDiffArea: 'min(20px, 0.02%)' }],
      antialiasing: 'subpixel' as const,
    };
    const failedTest = {
      ...takenBy('pays'),
      file: 'tests/cart.spec.ts',
      retry: 1,
      retries: 2,
    };

    const summary = await upload([
      {
        ...home,
        kind: 'image',
        tags: ['smoke'],
        description: 'Home',
        locale: 'es-CO',
        mediaType: 'print',
        document: { width: 1280, height: 4000 },
        baseName: 'old-home',
        diff,
        story,
      },
      { name: 'home', kind: 'aria', parentName: 'home', body: yaml },
      { ...home, body: png(3), repeat: 1, diff: 'relaxed' },
      { name: 'json', kind: 'text', extension: 'json', body: new TextEncoder().encode('{}') },
      { name: 'pays (failed)', kind: 'failure', body: png(4), test: failedTest },
    ]);

    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 5 });
    expect((to('finalize')[0]?.body as FinalizeSnapShardRequest).screenshots).toEqual([
      {
        name: 'home',
        kind: 'image',
        baseName: 'old-home',
        sha256: sha256Of(png(1)),
        tags: ['smoke'],
        description: 'Home',
        locale: 'es-CO',
        mediaType: 'print',
        document: { width: 1280, height: 4000 },
        diff,
        story,
        sdk: CORE_SDK,
      },
      {
        name: 'home',
        kind: 'aria',
        parentName: 'home',
        sha256: sha256Of(yaml),
        sdk: CORE_SDK,
      },
      { name: 'home', repeat: 1, diff: 'relaxed', sha256: sha256Of(png(3)), sdk: CORE_SDK },
      {
        name: 'json',
        kind: 'text',
        sha256: sha256Of(new TextEncoder().encode('{}')),
        sdk: CORE_SDK,
      },
      {
        name: 'pays (failed)',
        kind: 'failure',
        sha256: sha256Of(png(4)),
        test: failedTest,
        sdk: CORE_SDK,
      },
    ]);
    expect(loud().filter((line) => line.startsWith('warn: '))).toEqual([]);
  });

  it('uploads each file in its own type: the image by its content, the text by its extension', async () => {
    const { upload, to } = setup();
    const ascii = (text: string) => new TextEncoder().encode(text);
    const files: [string, Uint8Array, 'image' | 'text' | 'aria', string?][] = [
      ['image/png', png(1), 'image'],
      ['image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]), 'image'],
      ['image/webp', ascii('RIFF1234WEBPVP8 '), 'image'],
      ['image/gif', ascii('GIF89a123456'), 'image'],
      ['image/avif', new Uint8Array([0, 0, 0, 20, ...ascii('ftypmif10000avif')]), 'image'],
      ['application/yaml', ascii('- main'), 'aria'],
      ['text/plain', ascii('plain'), 'text'],
      ['application/json', ascii('{}'), 'text', 'json'],
      ['text/html', ascii('<p>'), 'text', '.HTML'],
      ['text/markdown', ascii('# Hi'), 'text', 'md'],
      ['text/plain', ascii('a,b'), 'text', 'csv'],
    ];

    await upload(
      files.map(([, body, kind, extension], index) => ({
        name: `file-${index}`,
        body,
        kind,
        ...(extension === undefined ? {} : { extension }),
      })),
    );

    const sent = new Map(
      to('upload').map(({ url, headers }) => [url.split('/').at(-1), headers.get('content-type')]),
    );
    expect(files.map(([, body]) => sent.get(sha256Of(body)))).toEqual(files.map(([type]) => type));
  });

  it('uploads the trace of an attempt once, and leaves out one that is no ZIP file or cannot be read', async () => {
    const { upload, to, loud } = setup();
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9]);
    const trace = join(scratch, 'trace.zip');
    const broken = join(scratch, 'broken.zip');
    writeFileSync(trace, zip);
    writeFileSync(broken, 'not a zip');

    const summary = await upload([
      { ...home, trace },
      { ...cart, trace },
      { name: 'about', body: png(3), trace: broken },
      { name: 'help', body: png(4), trace: join(scratch, 'gone.zip') },
    ]);

    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 4, files: 5 });
    expect((to('create')[0]?.body as CreateSnapBuildRequest).files).toContainEqual({
      sha256: sha256Of(zip),
    });
    expect(
      to('upload')
        .filter(({ headers }) => headers.get('content-type') === 'application/zip')
        .map(({ url }) => url),
    ).toEqual([`${BUILDS}/${BUILD}/files/${sha256Of(zip)}`]);
    const { screenshots } = to('finalize')[0]?.body as FinalizeSnapShardRequest;
    expect(screenshots.map((entry) => entry.trace)).toEqual([
      sha256Of(zip),
      sha256Of(zip),
      undefined,
      undefined,
    ]);
    expect(loud()).toContain(
      'warn: Probara Snap left out the trace, which is not a ZIP file of at most 50 MiB: "about"',
    );
    expect(loud()).toContain(
      'warn: Probara Snap left out the trace, whose file could not be read: "help"',
    );
  });

  it('cuts or leaves out what goes past a limit of Probara, and says it once per limit', async () => {
    const { upload, to, loud } = setup();
    const tags = Array.from({ length: 60 }, (_, index) => `tag-${index}`);

    const summary = await upload([
      {
        ...home,
        description: 'd'.repeat(2500),
        tags,
        locale: 'l'.repeat(65),
        document: { width: 1280, height: 1_000_001 },
        diff: { detectors: [] },
        story: { id: 's'.repeat(513) },
      },
      { ...cart, description: 'e'.repeat(2001), tags: ['t'.repeat(200)] },
      { name: 'about', body: png(3), story: { id: 'about', title: 't'.repeat(600) } },
      { name: 'late', body: png(5), repeat: 1001 },
      { name: 'binary', kind: 'text', body: new Uint8Array([0xff, 0xfe, 0x41]) },
      { name: 'nul', kind: 'text', body: new Uint8Array([0x41, 0, 0x42]) },
      { name: 'pays (failed)', kind: 'failure', path: join(scratch, 'missing.png') },
      { name: 'plain image', body: png(6), parentName: 'home' },
    ]);

    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 4 });
    expect((to('finalize')[0]?.body as FinalizeSnapShardRequest).screenshots).toEqual([
      {
        name: 'home',
        sha256: sha256Of(png(1)),
        description: 'd'.repeat(2000),
        tags: tags.slice(0, 50),
        sdk: CORE_SDK,
      },
      {
        name: 'cart',
        sha256: sha256Of(png(2)),
        description: 'e'.repeat(2000),
        tags: ['t'.repeat(128)],
        sdk: CORE_SDK,
      },
      {
        name: 'about',
        sha256: sha256Of(png(3)),
        story: { id: 'about', title: 't'.repeat(512) },
        sdk: CORE_SDK,
      },
      { name: 'plain image', sha256: sha256Of(png(6)), sdk: CORE_SDK },
    ]);
    expect(loud().filter((line) => line.startsWith('warn: '))).toEqual([
      'warn: Probara Snap cut the description to 2000 characters: "home", "cart"',
      'warn: Probara Snap cut the tags to 50, of 128 characters each: "home", "cart"',
      'warn: Probara Snap left out the locale, longer than 64 characters: "home"',
      'warn: Probara Snap left out the size of the page, over 1000000 pixels on a side: "home"',
      'warn: Probara Snap left out diff, which is no preset and no list of 1 to 8 valid detectors: "home"',
      'warn: Probara Snap left out the story, whose id is longer than 512 characters: "home"',
      'warn: Probara Snap cut the texts and the tags of the story: "about"',
      'warn: Probara Snap left out the screenshot, a repeat after the 1000th: "late"',
      'warn: Probara Snap left out the text, which is not UTF-8: "binary"',
      'warn: Probara Snap left out the text, which holds a NUL byte: "nul"',
      'warn: Probara Snap left out the screenshot of a failure, whose file could not be read: "pays (failed)"',
    ]);
  });

  it('cuts the names that are too long, and keeps each screenshot apart from the others', async () => {
    const { upload, to, loud } = setup();
    const long = 'n'.repeat(300);
    const test = {
      automationKey: 'k'.repeat(2000),
      file: 'f'.repeat(1100),
      titlePath: Array.from({ length: 60 }, () => 't'.repeat(1100)),
      caseDisplayIds: ['SHOP-1', 'S'.repeat(65)],
    };

    const summary = await upload([
      { ...home, name: `${long}1`, browser: 'b'.repeat(100), test },
      { ...cart, name: `${long}2`, browser: 'b'.repeat(100), test },
      {
        name: `${long}1`,
        kind: 'aria',
        parentName: `${long}1`,
        body: new TextEncoder().encode('- main'),
        browser: 'b'.repeat(100),
        test,
      },
    ]);

    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 3 });
    const [first, second, aria] = (to('finalize')[0]?.body as FinalizeSnapShardRequest).screenshots;
    expect([first?.name.length, second?.name.length]).toEqual([255, 255]);
    expect(first?.name).not.toBe(second?.name);
    expect(aria).toMatchObject({ name: first?.name, parentName: first?.name, test: first?.test });
    expect(first?.browser).toHaveLength(64);
    expect(first?.test?.automationKey).toHaveLength(1024);
    expect(first?.test?.file).toHaveLength(1024);
    expect(first?.test?.titlePath).toEqual(Array.from({ length: 50 }, () => 't'.repeat(1024)));
    expect(first?.test?.caseDisplayIds).toEqual(['SHOP-1']);
    expect(loud().filter((line) => line.startsWith('warn: '))).toEqual([
      expect.stringContaining('cut the name to 255 characters'),
      expect.stringContaining('cut the browser to 64 characters'),
      expect.stringContaining('cut what is too long in the test'),
    ]);
  });

  it('cuts a long name between its characters', async () => {
    const { upload, to } = setup();
    await upload([{ ...home, name: `a${'😀'.repeat(200)}` }]);

    const [sent] = (to('finalize')[0]?.body as FinalizeSnapShardRequest).screenshots;
    expect(sent?.name).toMatch(/^a(?:😀)+~[0-9a-f]+$/u);
  });

  it('leaves out traces, then ARIA snapshots, past the 5000 files and screenshots of a shard', async () => {
    const image = (index: number) => ({
      name: `shot-${index}`,
      body: new Uint8Array([...png(1), index >> 8, index & 255]),
    });
    const traces = [1, 2, 3].map((index) => {
      const path = join(scratch, `many-${index}.zip`);
      writeFileSync(path, new Uint8Array([0x50, 0x4b, 0x03, 0x04, index]));
      return path;
    });
    const aria = (name: string) => ({
      name,
      kind: 'aria' as const,
      parentName: name,
      body: new TextEncoder().encode(`- text: ${name}`),
    });
    const shots = (count: number) =>
      Array.from({ length: count }, (_, index) => {
        const trace = traces[index];
        return { ...image(index), ...(trace === undefined ? {} : { trace }) };
      });
    const held = shots(5001).map(({ body }) => sha256Of(body));

    const some = setup({}, held);
    expect(await some.upload([...shots(4998), aria('shot-0')])).toMatchObject({
      status: 'uploaded',
      screenshots: 4999,
    });
    expect((some.to('create')[0]?.body as CreateSnapBuildRequest).files).toHaveLength(5000);
    const kept = (some.to('finalize')[0]?.body as FinalizeSnapShardRequest).screenshots;
    expect(kept.filter(({ trace }) => trace !== undefined).map(({ name }) => name)).toEqual([
      'shot-0',
    ]);
    expect(some.loud()).toContain(
      'warn: Probara Snap left out the trace, past the 5000 files of a job: "shot-1", "shot-2"',
    );

    const all = setup({}, held);
    expect(await all.upload([aria('shot-0'), ...shots(5000), aria('shot-1')])).toMatchObject({
      status: 'uploaded',
      screenshots: 5000,
    });
    const { files } = all.to('create')[0]?.body as CreateSnapBuildRequest;
    expect(files).toHaveLength(5000);
    expect(all.loud()).toContain(
      'warn: Probara Snap left out the ARIA snapshot, past the 5000 screenshots of a job: "shot-0", "shot-1"',
    );

    const images = setup({}, held);
    expect((await images.upload(shots(5001))).error?.message).toBe(
      'a job sends at most 5000 screenshots: this one took 5001',
    );
    expect(images.requests).toEqual([]);
  });

  it('refuses the threshold of an untyped caller, which diff replaces, before any request', async () => {
    const { upload, requests, loud } = setup();
    const untyped: object = { threshold: 0.2 };
    expect((await upload([{ ...home, ...untyped }])).status).toBe('failed');
    expect(loud()).toEqual([
      'error: Could not send the Snap screenshots: the screenshot "home": threshold is no option any more: use diff, such as "tolerant" or { detectors }',
    ]);
    expect(requests).toEqual([]);
  });

  it('leaves out a file over 50 MiB, and creates no build when nothing is left', async () => {
    const { upload, requests, loud } = setup();
    const body = new Uint8Array(50 * 1024 * 1024 + 1);
    body.set(png(1));

    await expect(upload([{ name: 'huge', body }])).resolves.toEqual({
      status: 'empty',
      screenshots: 0,
      files: 0,
    });

    expect(requests).toEqual([]);
    expect(loud()).toEqual(['warn: Probara Snap left out the file, larger than 50 MiB: "huge"']);
  });

  it('tells screenshots of one name apart by their kind, their repeat and the retry of a failure', async () => {
    const { upload, to, loud } = setup();
    const text = new TextEncoder().encode('home');
    const failure = { name: 'home', kind: 'failure' as const, body: png(7) };

    const summary = await upload([
      home,
      { ...home, repeat: 1 },
      { name: 'home', kind: 'text', body: text },
      { name: 'home', kind: 'aria', body: text },
      { ...failure, test: { retry: 0 } },
      { ...failure, test: { retry: 1 } },
    ]);
    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 6 });
    expect(to('finalize')).toHaveLength(1);

    await upload([
      { name: 'home', kind: 'text', body: text },
      { name: 'home', kind: 'text', body: text },
    ]);
    expect(loud().at(-1)).toContain('two screenshots of one test are named "home"');
  });

  it('compares every image of the build as its diff says, one with its own as that one says', async () => {
    const { upload, to } = setup({ diff: 'relaxed' });
    await upload([
      home,
      { ...cart, diff: 'strict' },
      { name: 'menu', kind: 'aria', body: new TextEncoder().encode('- list') },
    ]);
    const { screenshots } = to('finalize')[0]?.body as FinalizeSnapShardRequest;
    expect(screenshots.map(({ name, diff }) => [name, diff])).toEqual([
      ['home', 'relaxed'],
      ['cart', 'strict'],
      ['menu', undefined],
    ]);
    expect(to('create')[0]?.body).not.toHaveProperty('diff');
  });

  it('sends the build of a run without screenshots when it was asked to', async () => {
    const { upload, to, loud } = setup({ allowEmpty: true });
    expect(await upload([])).toMatchObject({ status: 'uploaded', screenshots: 0, files: 0 });
    expect(to('create')[0]?.body).toEqual({ commit: COMMIT, branch: 'feat/cart', files: [] });
    expect(to('finalize')[0]?.body).toEqual({ screenshots: [] });
    expect(loud()).toEqual([
      `info: Sent the Snap build #4 without screenshots, in which every one of the baseline is removed: ${BUILD_URL}`,
    ]);
  });

  it('fails without a connection when the upload is required, unless reporting was turned off', async () => {
    const env = { PROBARA_COMMIT: COMMIT, PROBARA_BRANCH: 'feat/cart' };
    expect(await setup({ env }).upload([home])).toMatchObject({ status: 'disabled' });
    const { upload, loud, requests } = setup({ env, required: true });
    const summary = await upload([home]);
    expect(summary.status).toBe('failed');
    expect(summary.error?.message).toContain('PROBARA_API_TOKEN');
    expect(loud()).toHaveLength(1);
    expect(requests).toEqual([]);
    const off = setup({ env: { ...env, PROBARA_ENABLED: 'false' }, required: true });
    expect(await off.upload([home])).toMatchObject({ status: 'disabled' });
  });

  describe('with an output folder', () => {
    const env = {};
    const saveTo = (name: string, options: Partial<UploadSnapOptions> = {}) => {
      const folder = join(scratch, name);
      return { folder, ...setup({ env, output: folder, ...options }) };
    };
    const read = (folder: string, file: string) =>
      JSON.parse(readFileSync(join(folder, file), 'utf8')) as Record<string, unknown>;

    it('saves every file with what is said of it, and needs neither a token, a commit nor Probara', async () => {
      const trace = join(scratch, 'trace.zip');
      writeFileSync(trace, new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]));
      const { folder, upload, requests, loud } = saveTo('saved', {
        buildName: 'Web UI',
        mode: 'monitoring',
        subset: true,
        testReport: { status: 'passed', startedAt: 5, durationMs: 9 },
        sdk: { name: '@probara/vitest-reporter', version: '1.0.0' },
        diff: 'relaxed',
      });
      const summary = await upload([
        { ...home, name: 'cart / paid', browser: 'chromium', test: takenBy('k1'), trace },
        { name: 'cart / paid', kind: 'aria', parentName: 'cart / paid', body: Buffer.from('- a') },
        { name: 'body', kind: 'text', extension: 'json', body: Buffer.from('{}') },
      ]);

      expect(summary).toEqual({ status: 'saved', screenshots: 3, files: 4, folder });
      expect(requests).toEqual([]);
      expect(loud()).toEqual([expect.stringContaining(`probara snap upload ${folder}`)]);
      const [own = ''] = readdirSync(folder);
      expect(own).toMatch(/^web-ui-[0-9a-f]{12}$/);
      const saved = readdirSync(join(folder, own));
      const image = saved.find((file) => /^cart-paid-[0-9a-f]{12}\.png$/.test(file)) as string;
      expect(saved).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^cart-paid-[0-9a-f]{12}\.aria\.yml$/),
          expect.stringMatching(/^body-[0-9a-f]{12}\.json$/),
          'build.probara.json',
          'traces',
        ]),
      );
      expect(new Uint8Array(readFileSync(join(folder, own, image)))).toEqual(home.body);
      const [zip] = readdirSync(join(folder, own, 'traces'));
      expect(read(join(folder, own), `${image}.probara.json`)).toEqual({
        name: 'cart / paid',
        browser: 'chromium',
        diff: 'relaxed',
        test: takenBy('k1'),
        trace: `traces/${zip}`,
        sdk: { name: '@probara/vitest-reporter', version: '1.0.0' },
      });
      expect(read(join(folder, own), 'build.probara.json')).toEqual({
        tool: '@probara/vitest-reporter',
        build: {
          buildName: 'Web UI',
          mode: 'monitoring',
          subset: true,
          testReport: { status: 'passed', startedAt: 5, durationMs: 9 },
        },
        files: saved.filter((file) => !file.endsWith('.probara.json') && file !== 'traces').sort(),
      });
    });

    /** The screenshots of each build a folder holds, as an upload would find them. */
    const heldIn = (folder: string) =>
      Object.fromEntries(
        readdirSync(folder, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map(({ name }) => {
            const { build, files } = read(join(folder, name), 'build.probara.json') as {
              build: { buildName?: string };
              files: string[];
            };
            const part = /-\d+-of-\d+$/.exec(name)?.[0] ?? '';
            const names = files
              .map((file) => read(join(folder, name), `${file}.probara.json`)['name'])
              .sort();
            return [`${build.buildName ?? 'default'}${part}`, names];
          }),
      );
    const shard = (index: number, total: number) => ({ shard: { index, total } });

    it('replaces its own build, and says which others an earlier run left there', async () => {
      const { folder, upload } = saveTo('again', { buildName: 'before' });
      await upload([home, cart]);
      writeFileSync(join(folder, 'mine.png'), png(9));
      await saveTo('again', { sdk: { name: '@probara/other', version: '1.0.0' } }).upload([home]);
      const next = saveTo('again', { buildName: 'after' });
      await next.upload([cart]);
      await next.upload([home]);
      expect(heldIn(folder)).toEqual({
        before: ['cart', 'home'],
        after: ['home'],
        default: ['home'],
      });
      expect(existsSync(join(folder, 'mine.png'))).toBe(true);
      const told = next.loud().filter((line) => line.startsWith('warn'));
      expect(told).toHaveLength(2);
      expect(told[0]).toContain(
        `${folder} still holds what another run saved: the build "before".`,
      );
      expect(told[0]).toContain('remove the folder before the tests');
    });

    it('keeps the builds of one run apart, also when they take the same screenshot or have like names', async () => {
      const outputBuildNames = ['ui/web', 'ui-web'];
      const { folder } = saveTo('names');
      const warned: string[] = [];
      for (const buildName of outputBuildNames) {
        const { upload, loud } = saveTo('names', { buildName, outputBuildNames });
        await upload([home]);
        warned.push(...loud().filter((line) => line.startsWith('warn')));
      }
      expect(heldIn(folder)).toEqual({ 'ui/web': ['home'], 'ui-web': ['home'] });
      const env = { PROBARA_SNAP_NONCE: 'run-1' };
      const inRun = saveTo('one-run', { buildName: 'one', env });
      await inRun.upload([home]);
      const second = saveTo('one-run', { buildName: 'two', env });
      await second.upload([home]);
      expect(heldIn(inRun.folder)).toEqual({ one: ['home'], two: ['home'] });
      warned.push(...second.loud().filter((line) => line.startsWith('warn')));
      expect(warned).toEqual([]);
    });

    it('replaces its own shard only: the others may come from a cache, saved by another run', async () => {
      const { folder } = saveTo('shards');
      const env = { PROBARA_SNAP_NONCE: 'run-1' };
      for (const index of [0, 1]) await saveTo('shards', shard(index, 2)).upload([home]);
      const again = saveTo('shards', { ...shard(1, 2), env });
      expect(await again.upload([])).toMatchObject({ status: 'saved' });
      expect(heldIn(folder)).toEqual({ 'default-1-of-2': ['home'], 'default-2-of-2': [] });
      expect(again.loud()[0]).toContain(
        'still holds what another run saved: the build "default" (shard 1 of 2).',
      );
      const other = saveTo('shards', { ...shard(0, 3), env });
      await other.upload([cart]);
      expect(Object.keys(heldIn(folder))).toHaveLength(3);
      expect(other.loud()[0]).toContain('"default" (shard 1 of 2), "default" (shard 2 of 2)');
    });

    it('takes away only the folders it made', async () => {
      const { folder, upload } = saveTo('others');
      mkdirSync(join(folder, 'mine'), { recursive: true });
      const list = JSON.stringify({ build: {}, files: ['../kept.png'], tool: '@probara/core' });
      writeFileSync(join(folder, 'mine/build.probara.json'), list);
      writeFileSync(join(folder, 'kept.png'), png(3));
      await upload([home]);
      expect(readdirSync(folder)).toEqual(expect.arrayContaining(['mine', 'kept.png']));
    });

    it('saves what the build is compared with, and says that the pull request and the nonce are of the upload', async () => {
      const { folder, upload, loud } = saveTo('compared', {
        baseBranch: 'develop',
        referenceBranch: 'release',
        referenceCommit: 'a'.repeat(40),
        pullRequest: 7,
        nonce: 'run-7',
      });
      await upload([home]);
      const [own = ''] = readdirSync(folder);
      expect(read(join(folder, own), 'build.probara.json')['build']).toEqual({
        baseBranch: 'develop',
        referenceBranch: 'release',
        referenceCommit: 'a'.repeat(40),
      });
      expect(loud()[0]).toBe(
        'warn: The pull request and the nonce are not saved with the screenshots, since they are of the run that sends them: give them to probara snap upload (--pull-request, PROBARA_SNAP_NONCE)',
      );
    });

    it('saves nothing while reporting is turned off, and says why a folder cannot be written', async () => {
      const off = saveTo('off', { env: { PROBARA_ENABLED: 'false' } });
      expect(await off.upload([home])).toMatchObject({ status: 'disabled' });
      writeFileSync(join(scratch, 'a-file'), '');
      const { upload } = saveTo('a-file');
      expect(await upload([home])).toMatchObject({ status: 'failed' });
    });
  });

  it('sends nothing and says nothing without screenshots, or while reporting is off', async () => {
    const none = setup();
    await expect(none.upload([])).resolves.toEqual({ status: 'empty', screenshots: 0, files: 0 });
    expect(none.requests).toEqual([]);
    expect(none.lines).toEqual([]);

    const off = setup({ env: { ...ENV, PROBARA_ENABLED: 'false' } });
    await expect(off.upload([home])).resolves.toEqual({
      status: 'disabled',
      screenshots: 0,
      files: 0,
    });
    const unconfigured = setup({ env: {} });
    await expect(unconfigured.upload([home])).resolves.toMatchObject({ status: 'disabled' });
    expect([...off.requests, ...unconfigured.requests]).toEqual([]);
    expect([...off.loud(), ...unconfigured.loud()]).toEqual([]);
  });

  it('takes the commit of a SHA-256 repository', async () => {
    const { upload, requests } = setup({ env: { ...ENV, PROBARA_COMMIT: 'b'.repeat(64) } });
    await upload([home]);

    expect(JSON.stringify(requests)).toContain('b'.repeat(64));
  });

  it('refuses a commit that is not a full SHA, a missing branch and a body that is no image, before any request', async () => {
    const short = setup({ env: { ...ENV, PROBARA_COMMIT: 'a1b2c3d' } });
    await short.upload([home]);
    const unbranched = setup({ env: { ...ENV, PROBARA_BRANCH: '' } });
    await unbranched.upload([home]);
    const text = setup();
    await text.upload([{ name: 'home', body: new TextEncoder().encode('<svg/>') }]);
    const unreadable = setup();
    await unreadable.upload([{ name: 'home', path: join(scratch, 'missing.png') }]);

    expect([short, unbranched, text, unreadable].flatMap(({ requests }) => requests)).toEqual([]);
    expect(short.loud()).toEqual([
      'error: Could not send the Snap screenshots: the commit must be a full SHA: set PROBARA_COMMIT',
    ]);
    expect(unbranched.loud()).toEqual([
      'error: Could not send the Snap screenshots: the branch is not known: set PROBARA_BRANCH',
    ]);
    expect(text.loud()).toEqual([
      'error: Could not send the Snap screenshots: the screenshot "home" is not an image Probara takes: PNG, JPEG, WebP, AVIF or GIF',
    ]);
    expect(unreadable.loud()[0]).toMatch(
      /^error: Could not send the Snap screenshots: could not read the screenshot "home": /,
    );
  });

  it('refuses two screenshots of one test that share a name, browser, viewport and color mode', async () => {
    const { upload, requests, loud } = setup();
    const refused =
      'error: Could not send the Snap screenshots: two screenshots of one test are named "home" (same browser, viewport and color mode): a test holds one of each';

    await upload([home, { ...cart, name: 'home' }]);
    expect(requests).toEqual([]);
    expect(loud()).toEqual([refused]);

    const oneTest = setup();
    await oneTest.upload([
      { ...home, test: takenBy('a') },
      { ...cart, name: 'home', test: takenBy('a') },
    ]);
    expect(oneTest.requests).toEqual([]);
    expect(oneTest.loud()).toEqual([refused]);

    const browsers = setup();
    await browsers.upload([
      { ...home, browser: 'chromium' },
      { ...home, browser: 'firefox' },
    ]);
    expect(browsers.to('finalize')).toHaveLength(1);
  });

  it('sends one name of a test that ran in two projects as two screenshots, each with its project', async () => {
    const { upload, to, loud } = setup();
    const long = 'p'.repeat(300);

    await upload([
      { ...home, test: { ...takenBy('home.spec.ts > renders'), project: 'spanish' } },
      { ...cart, name: 'home', test: { ...takenBy('home.spec.ts > renders'), project: 'english' } },
      { ...cart, name: 'home', test: { ...takenBy('home.spec.ts > renders'), project: long } },
    ]);

    const [sent] = to('finalize').map(({ body }) => body as { screenshots: { test: unknown }[] });
    const projects = sent?.screenshots.map(({ test }) => (test as { project: string }).project);
    expect(projects?.slice(0, 2)).toEqual(['spanish', 'english']);
    expect(projects?.[2]).toMatch(/^p{246}~[0-9a-f]{8}$/);
    expect(loud().filter((line) => line.startsWith('error'))).toEqual([]);
  });

  it('refuses one name taken twice by a test in one project', async () => {
    const { upload, requests, loud } = setup();
    const test = { ...takenBy('a'), project: 'spanish' };

    await upload([
      { ...home, test },
      { ...cart, name: 'home', test },
    ]);

    expect(requests).toEqual([]);
    expect(loud()).toEqual([
      expect.stringContaining('two screenshots of one test are named "home"'),
    ]);
  });

  it('sends the same name taken by two tests as two screenshots of the build', async () => {
    const { upload, to, loud } = setup();

    await upload([
      { ...home, test: takenBy('home.spec.ts > renders') },
      { ...cart, name: 'home', test: takenBy('cart.spec.ts > renders') },
    ]);

    expect(to('finalize').map(({ body }) => body)).toEqual([
      {
        screenshots: [
          {
            name: 'home',
            sha256: sha256Of(png(1)),
            test: takenBy('home.spec.ts > renders'),
            sdk: CORE_SDK,
          },
          {
            name: 'home',
            sha256: sha256Of(png(2)),
            test: takenBy('cart.spec.ts > renders'),
            sdk: CORE_SDK,
          },
        ],
      },
    ]);
    expect(loud()).toEqual([
      `info: Sent 2 screenshots to the Snap build #4 (2 new files): ${BUILD_URL}`,
    ]);
  });

  it('finalizes the shard of a sharded run that took no screenshot, quietly', async () => {
    const { upload, to, loud, lines } = setup({ shard: { index: 1, total: 2 }, nonce: 'run-42' });

    const summary = await upload([]);

    expect(to('create').map(({ body }) => body)).toEqual([
      {
        commit: COMMIT,
        branch: 'feat/cart',
        ciNonce: 'run-42',
        shard: { index: 1, total: 2 },
        files: [],
      },
    ]);
    expect(to('upload')).toEqual([]);
    expect(to('finalize').map(({ body }) => body)).toEqual([{ screenshots: [] }]);
    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 0, files: 0 });
    expect(loud()).toEqual([]);
    expect(lines).toContain(
      `debug: Finalized the shard 2 of 2 of the Snap build #4 without screenshots: ${BUILD_URL}`,
    );
  });

  it('joins the build of a run split across machines by its nonce alone, without a shard total', async () => {
    const env = { ...ENV, GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' };
    const { upload, to, loud } = setup({ parallel: true, env });

    const summary = await upload([home]);

    expect(to('create')[0]?.body).toMatchObject({ ciNonce: '4521' });
    expect(to('create')[0]?.body).not.toHaveProperty('shard');
    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 1 });
    expect(loud()).toEqual([
      `info: Sent 1 screenshot to the Snap build #4 (1 new file), which waits for "probara snap finalize": ${BUILD_URL}`,
    ]);

    const named = setup({ parallel: true, env, nonce: 'mine' });
    await named.upload([home]);
    expect(named.to('create')[0]?.body).toMatchObject({ ciNonce: 'mine' });
    expect(named.to('create')[0]?.body).not.toHaveProperty('shard');
  });

  it('joins the build of a split run from a machine that took no screenshot, quietly', async () => {
    const { upload, to, loud, lines } = setup({ parallel: true, nonce: 'run-42' });

    const summary = await upload([]);

    expect(to('create').map(({ body }) => body)).toEqual([
      { commit: COMMIT, branch: 'feat/cart', ciNonce: 'run-42', files: [] },
    ]);
    expect(to('finalize').map(({ body }) => body)).toEqual([{ screenshots: [] }]);
    expect(summary).toMatchObject({ status: 'uploaded', screenshots: 0, files: 0 });
    expect(loud()).toEqual([]);
    expect(lines).toContain(`debug: Joined the Snap build #4 without screenshots: ${BUILD_URL}`);
  });

  it('refuses a machine of a split run without a nonce before any request, and sends the shard of one that has both', async () => {
    const { upload, requests, loud } = setup({ parallel: true });

    await expect(upload([home])).resolves.toMatchObject({ status: 'failed' });

    expect(requests).toEqual([]);
    expect(loud()).toEqual([
      'error: Could not send the Snap screenshots: a run split across machines needs a nonce its machines share, and this CI gives none: set one (PROBARA_SNAP_NONCE in a reporter) to the same value on every machine',
    ]);

    const shard = { index: 0, total: 2 };
    const sharded = setup({ parallel: true, shard, nonce: 'run-42' });
    await sharded.upload([home]);
    expect(sharded.to('create')[0]?.body).toMatchObject({ ciNonce: 'run-42', shard });
  });

  it('joins a build with no shard total by a nonce that was set, and leaves it to the finalize', async () => {
    const env = { ...ENV, PROBARA_SNAP_NONCE: 'nightly-7' };
    const byVariable = setup({ env });
    const byOption = setup({ env, nonce: 'mine' });

    await byVariable.upload([home]);
    await byOption.upload([home]);

    expect(byVariable.to('create')[0]?.body).toMatchObject({ ciNonce: 'nightly-7' });
    expect(byVariable.to('create')[0]?.body).not.toHaveProperty('shard');
    expect(byOption.to('create')[0]?.body).toMatchObject({ ciNonce: 'mine' });
    expect(byVariable.loud()).toEqual([
      `info: Sent 1 screenshot to the Snap build #4 (1 new file), which waits for "probara snap finalize": ${BUILD_URL}`,
    ]);

    const without = setup({ env });
    expect(await without.upload([])).toMatchObject({ status: 'uploaded', screenshots: 0 });
    expect(without.to('create')[0]?.body).toMatchObject({ ciNonce: 'nightly-7', files: [] });

    const whole = setup({ env, shard: { index: 0, total: 1 } });
    await whole.upload([home]);
    expect(whole.to('create')[0]?.body).toMatchObject({ shard: { index: 0, total: 1 } });
  });

  it('sends the commit, the branches, the pull request and the build name that were set', async () => {
    const variables = {
      PROBARA_SNAP_BASE_BRANCH: 'develop',
      PROBARA_SNAP_PULL_REQUEST: '40',
      PROBARA_SNAP_BUILD_NAME: 'mobile',
    };
    const byVariable = setup({ env: { ...ENV, ...variables } });
    await byVariable.upload([home]);
    expect(byVariable.to('create')[0]?.body).toMatchObject({
      commit: COMMIT,
      branch: 'feat/cart',
      baseBranch: 'develop',
      pullRequestNumber: 40,
      name: 'mobile',
    });

    const byOption = setup({
      env: { ...ENV, ...variables },
      commit: HEAD,
      branch: 'fix/cart',
      baseBranch: 'release',
      pullRequest: false,
      buildName: 'desktop',
    });
    await byOption.upload([home]);
    expect(byOption.to('create')[0]?.body).toMatchObject({
      commit: HEAD,
      branch: 'fix/cart',
      baseBranch: 'release',
      name: 'desktop',
    });
    expect(byOption.to('create')[0]?.body).not.toHaveProperty('pullRequestNumber');

    const byRunSource = setup({ source: { commit: HEAD, branch: 'fix/cart' } });
    await byRunSource.upload([home]);
    expect(byRunSource.to('create')[0]?.body).toMatchObject({ commit: HEAD, branch: 'fix/cart' });
    const shortSource = setup({ source: { commit: 'abc1234' } });
    await shortSource.upload([home]);
    expect(shortSource.to('create')[0]?.body).toMatchObject({ commit: COMMIT });

    const wrong = setup({ env: { ...ENV, PROBARA_SNAP_PULL_REQUEST: '#40' } });
    await wrong.upload([home]);
    expect(wrong.requests).toEqual([]);
    expect(wrong.loud()).toEqual([
      'error: Could not send the Snap screenshots: PROBARA_SNAP_PULL_REQUEST must be the number of a pull request, or false for none',
    ]);
  });

  it.each([0, -1, 1.5, Number.NaN])(
    'uploads every file with a concurrency of %s, as with none',
    async (concurrency) => {
      const { upload, to } = setup({ concurrency });
      await expect(upload([home, cart])).resolves.toMatchObject({ status: 'uploaded', files: 2 });
      expect(to('upload')).toHaveLength(2);
    },
  );

  it('refuses a file that changed after its build was created, without sending it', async () => {
    const path = join(scratch, 'changing.png');
    writeFileSync(path, png(7));
    const { upload, to, scripted, loud } = setup();
    scripted.create.shift = () => {
      writeFileSync(path, png(8));
      return undefined;
    };

    await expect(upload([{ name: 'home', path }])).resolves.toMatchObject({ status: 'failed' });

    expect(to('upload')).toEqual([]);
    expect(loud()).toEqual([
      'error: Could not send the Snap screenshots: the file of the screenshot "home" changed while it was sent',
    ]);
  });

  it('reads a screenshot from its file, and lowercases the commit', async () => {
    const path = join(scratch, 'home.png');
    writeFileSync(path, png(9));
    const { upload, to } = setup({ env: { ...ENV, PROBARA_COMMIT: 'A'.repeat(40) } });

    await upload([{ name: 'home', path }]);

    expect(to('create')[0]?.body).toMatchObject({ commit: COMMIT });
    expect(new Uint8Array(to('upload')[0]?.body as ArrayBuffer)).toEqual(png(9));
  });

  it('never rejects and never logs the token', async () => {
    const { upload, lines } = setup({
      fetch: () => Promise.reject(new Error(`socket hang up ${TOKEN}`)),
      maxRetries: 0,
    });

    await expect(upload([home])).resolves.toMatchObject({ status: 'failed' });
    await expect(
      uploadSnapScreenshots(null as unknown as UploadSnapOptions),
    ).resolves.toMatchObject({ status: 'failed' });
    expect(lines.join('\n')).not.toContain(TOKEN);
    expect(lines.join('\n')).toContain('[redacted]');
  });
  describe('parentCommits', () => {
    const repo = join(scratch, 'checkout');
    const gitIn = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: 'Probara',
          GIT_AUTHOR_EMAIL: 'snap@probara.test',
          GIT_COMMITTER_NAME: 'Probara',
          GIT_COMMITTER_EMAIL: 'snap@probara.test',
        },
      }).trim();
    const commit = (message: string) => {
      gitIn('commit', '--quiet', '--allow-empty', '-m', message);
      return gitIn('rev-parse', 'HEAD');
    };
    const shas: Record<string, string> = {};
    const mergeRequest = () => ({
      ...ENV,
      GITLAB_CI: 'true',
      CI_COMMIT_REF_NAME: 'feature',
      CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main',
      PROBARA_COMMIT: shas['F1'] as string,
      PROBARA_BRANCH: 'feature',
    });

    execFileSync('git', ['init', '--quiet', '--initial-branch=main', repo]);
    shas['C0'] = commit('C0');
    shas['C1'] = commit('C1');
    gitIn('checkout', '--quiet', '-b', 'feature');
    shas['F1'] = commit('F1');
    gitIn('checkout', '--quiet', 'main');
    shas['C2'] = commit('C2');
    gitIn('checkout', '--quiet', 'feature');

    it('sends the merge base of the head and its base branch, then its ancestors, read from the git checkout', async () => {
      const { upload, to } = setup({ env: mergeRequest(), cwd: repo });

      await expect(upload([home])).resolves.toMatchObject({ status: 'uploaded' });

      expect(to('create')[0]?.body).toMatchObject({
        baseBranch: 'main',
        parentCommits: [shas['C1'], shas['C0']],
      });
    });

    it('sends the merge base with the default branch for a branch without a pull request', async () => {
      const { upload, to } = setup({
        env: { ...ENV, PROBARA_COMMIT: shas['F1'] as string, PROBARA_BRANCH: 'feature' },
        cwd: repo,
      });

      await upload([home]);

      expect(to('create')[0]?.body).toMatchObject({ parentCommits: [shas['C1'], shas['C0']] });
      expect(to('create')[0]?.body).not.toHaveProperty('baseBranch');
    });

    it('still sends the build without parentCommits outside a git repository', async () => {
      const outside = mkdtempSync(join(tmpdir(), 'probara-core-snap-outside-'));
      try {
        const { upload, to, loud, lines } = setup({ env: mergeRequest(), cwd: outside });

        await expect(upload([home])).resolves.toMatchObject({ status: 'uploaded' });

        expect(to('create')[0]?.body).not.toHaveProperty('parentCommits');
        expect(lines.filter((line) => line.startsWith('warn: '))).toEqual([
          expect.stringContaining(NO_BASELINE),
        ]);
        expect(loud()).toEqual([
          `info: Sent 1 screenshot to the Snap build #4 (1 new file): ${BUILD_URL}`,
        ]);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });
  });
});
