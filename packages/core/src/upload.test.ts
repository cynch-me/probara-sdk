import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReportRequest } from './api.js';
import type { GitFacts } from './git.js';
import { createReporter, type ReporterOptions } from './reporter.js';
import { readResultsFile } from './results-file.js';

const ENV = { PROBARA_API_TOKEN: 'probara_live_x', PROBARA_PROJECT: 'SHOP' };
const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2W3';
const GIT: GitFacts = {
  branch: 'feat/cart',
  commit: 'a'.repeat(40),
  commitAuthor: 'Ana Ruiz',
  repository: 'acme/shop',
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

/** Reports `count` passed tests and returns the bodies Probara got. */
async function report(options: ReporterOptions = {}, count = 1, down = false) {
  const bodies: ReportRequest[] = [];
  const reporter = createReporter({
    env: ENV,
    git: () => Promise.resolve(GIT),
    now: () => new Date('2026-09-29T14:05:00.000Z'),
    clientName: '@probara/jest-reporter/1.2.3',
    maxRetries: 0,
    fetch: (_url, init) => {
      if (down) return Promise.resolve(json(503, {}));
      const body = JSON.parse(init?.body as string) as ReportRequest;
      bodies.push(body);
      return Promise.resolve(
        json(201, {
          run: { ulid: RUN, displayId: 'R-1', state: 'open' },
          upload: null,
          results: body.results.map(() => ({
            outcome: 'recorded',
            caseUlid: RUN,
            resultUlid: RUN,
          })),
          summary: { recorded: body.results.length, created: 0, unmatched: 0 },
        }),
      );
    },
    ...options,
  });
  for (let index = 0; index < count; index += 1) {
    reporter.addResult({
      identity: { file: 'a.test.ts', titlePath: [`test ${index}`] },
      status: 'passed',
    });
  }
  const summary = await reporter.complete({ failures: [] });
  return { bodies, summary };
}

describe('the upload of a report', () => {
  it('says who sent it, and reads a developer machine from git', async () => {
    const { bodies } = await report({ upload: { framework: 'jest 30.0.0', shard: '1/3' } });
    const [body] = bodies;
    expect(body?.upload).toEqual({
      key: expect.stringMatching(/^[\x21-\x7e]{1,64}$/) as string,
      client: '@probara/jest-reporter/1.2.3',
      framework: 'jest 30.0.0',
      ci: false,
      ...GIT,
      shard: '1/3',
      startedAt: '2026-09-29T14:05:00.000Z',
      finished: true,
      originalExitCode: 0,
      exitCode: 0,
    });
    expect(body?.run.source).toEqual(GIT);
  });

  it('repeats one key in every chunk, and finishes with the last', async () => {
    const { bodies } = await report({ chunkSize: 2 }, 5);
    expect(new Set(bodies.map((body) => body.upload?.key)).size).toBe(1);
    expect(bodies.map((body) => body.upload?.finished)).toEqual([false, false, true]);
    expect(bodies.map((body) => body.upload?.exitCode)).toEqual([undefined, undefined, 0]);
  });

  it('lets the CI and the settings win over git, whose author is only of the same commit', async () => {
    const { bodies } = await report({
      env: {
        ...ENV,
        CIRCLECI: 'true',
        CIRCLE_SHA1: 'b'.repeat(40),
        CIRCLE_JOB: 'e2e',
        CIRCLE_BUILD_URL: 'https://circleci.com/gh/acme/shop/77',
        CIRCLE_PULL_REQUEST: 'https://github.com/acme/shop/pull/17',
        CIRCLE_NODE_INDEX: '1',
        CIRCLE_NODE_TOTAL: '4',
        PROBARA_VARIANT: 'linux',
      },
      source: { branch: 'release' },
    });
    expect(bodies[0]?.upload).toMatchObject({
      ci: true,
      provider: 'circleci',
      variant: 'linux',
      branch: 'release',
      commit: 'b'.repeat(40),
      repository: 'acme/shop',
      job: 'e2e',
      jobUrl: 'https://circleci.com/gh/acme/shop/77',
      pullRequestNumber: 17,
      pullRequestUrl: 'https://github.com/acme/shop/pull/17',
      shard: '2/4',
    });
    expect(bodies[0]?.upload).not.toHaveProperty('commitAuthor');
    expect(bodies[0]?.run.source).toEqual({
      provider: 'circleci',
      branch: 'release',
      commit: 'b'.repeat(40),
      repository: 'acme/shop',
      pullRequestNumber: 17,
      ciJob: 'e2e',
      buildUrl: 'https://circleci.com/gh/acme/shop/77',
    });
  });

  it('warns once when a CI gives no run id, and only then', async () => {
    const warnings = async (options: Parameters<typeof report>[0]) => {
      const lines: string[] = [];
      const warn = (message: string) => {
        lines.push(message);
      };
      const none = () => undefined;
      await report({ ...options, logger: { debug: none, info: none, warn, error: none } });
      return lines.filter((line) => line.includes('PROBARA_CI_RUN_ID'));
    };
    const ci = { ...ENV, CI: 'true' };
    expect(await warnings({ env: ci })).toHaveLength(1);
    expect(await warnings({ env: { ...ci, PROBARA_CI_RUN_ID: '77' } })).toEqual([]);
    expect(await warnings({ env: ci, source: { ciRunId: '77' } })).toEqual([]);
    expect(await warnings({ env: ci, source: false })).toEqual([]);
    expect(await warnings({ env: ENV })).toEqual([]);
  });

  it('sends no fact of the code with source: false, and survives a git that fails', async () => {
    const off = await report({ source: false });
    expect(off.bodies[0]?.run).not.toHaveProperty('source');
    expect(off.bodies[0]?.upload).not.toHaveProperty('branch');
    const broken = await report({ git: () => Promise.reject(new Error('no git')) });
    expect(broken.summary.status).toBe('completed');
    expect(broken.bodies[0]?.upload).not.toHaveProperty('branch');
  });

  describe('with a checkout', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'probara-core-upload-'));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('sends the owners of the test files, from the configured file when there is one', async () => {
      mkdirSync(join(dir, '.git'));
      writeFileSync(join(dir, 'CODEOWNERS'), '*.test.ts @acme/web');
      writeFileSync(join(dir, 'OTHER'), '* @acme/qa');
      const found = await report({ rootDir: dir });
      expect(found.bodies[0]?.results[0]).toMatchObject({
        file: 'a.test.ts',
        owners: ['@acme/web'],
      });
      const configured = await report({ rootDir: dir, codeowners: 'OTHER' });
      expect(configured.bodies[0]?.results[0]?.owners).toEqual(['@acme/qa']);
    });

    it('keeps the upload in the results file, and sends it again as it was', async () => {
      const path = join(dir, 'results.json');
      await report({ resultsFile: path, upload: { framework: 'jest' } }, 1, true);
      const file = await readResultsFile(path);
      if (!file.ok) throw new Error(file.error);
      expect(file.upload).toMatchObject({ framework: 'jest', branch: 'feat/cart', ci: false });
      expect(file.upload).not.toHaveProperty('finished');
      const { bodies } = await report({
        ...file.options,
        upload: { stored: file.upload },
        git: () => Promise.resolve({ branch: 'another' }),
      });
      expect(bodies[0]?.upload).toMatchObject({ ...file.upload, finished: true });
      expect(bodies[0]?.run.source).toEqual(GIT);
    });
  });
});
