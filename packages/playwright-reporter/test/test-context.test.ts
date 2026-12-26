/**
 * `@probara/playwright-reporter/test-context` in a real `playwright test` with two workers: the
 * reporter opens the run before the tests start, the workers it forks inherit where to find it,
 * and the requests of each test carry the run and the very key the reporter sends the test with.
 * The page test runs only where Playwright's Chromium is installed.
 */
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createWorkspace,
  PLAYWRIGHT_DIR,
  probaraEnv,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const TIMEOUT = 180_000;
const CONFIG = 'playwright.test-context.config.js';

function chromiumInstalled(): boolean {
  try {
    const require = createRequire(join(PLAYWRIGHT_DIR, 'package.json'));
    const { chromium } = require('@playwright/test') as {
      chromium: { executablePath(): string };
    };
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

interface Hit {
  method: string;
  path: string;
  header: string | undefined;
  kept: string | undefined;
  body: string;
}

/** The app under test: answers every request, and records its path, headers and body. */
async function startEcho(): Promise<{ url: string; hits: Hit[]; server: Server }> {
  const hits: Hit[] = [];
  const server = createServer((request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const header = request.headers['probara-test-context'];
      const kept = request.headers['x-kept'];
      hits.push({
        method: request.method ?? '',
        path: request.url ?? '',
        header: typeof header === 'string' ? header : undefined,
        kept: typeof kept === 'string' ? kept : undefined,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      response.setHeader('content-type', request.url === '/page' ? 'text/html' : 'text/plain');
      response.end(request.url === '/page' ? '<p>page</p>' : 'ok');
    });
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}`, hits, server };
}

function keysOf(fake: FakeProbara): Map<string, string> {
  const keys = new Map<string, string>();
  for (const entry of fake.reports().flatMap((report) => report.results)) {
    const key = entry.automationKey ?? '';
    keys.set(key.split(' > ').at(-1) ?? '', key);
  }
  return keys;
}

function headerOf(runUlid: string, key: string | undefined): string {
  return `run_ulid=${runUlid};automation_key=${encodeURIComponent(key ?? '')}`;
}

describe('the test context with the reporter configured', () => {
  let fake: FakeProbara;
  let echo: Awaited<ReturnType<typeof startEcho>>;
  let workspace: Workspace;
  let run: CommandRun;
  const browser = chromiumInstalled();

  beforeAll(async () => {
    fake = await startFakeProbara({ token: 'prb_test_T0KEN_must_never_leak_42' });
    echo = await startEcho();
    workspace = await createWorkspace();
    run = await workspace.playwright(
      ['test', '--config', CONFIG, '--reporter=line,@probara/playwright-reporter'],
      probaraEnv(fake.baseUrl, { ECHO_URL: echo.url, FIXTURE_BROWSER: String(browser) }),
    );
  }, TIMEOUT);

  afterAll(async () => {
    echo.server.close();
    await fake.close();
    await workspace.remove();
  });

  it('opens one run before the tests start, reports into it and closes it', () => {
    expect(run.exitCode, run.stdout + run.stderr).toBe(0);
    expect(fake.runs().map((created) => created.state)).toEqual(['closed']);
    expect(fake.requestsTo('createRun')).toHaveLength(1);
  });

  it('sends the run and the key the reporter reports each test with, from every worker', () => {
    const [created] = fake.runs();
    const keys = keysOf(fake);
    expect(keys.get('adds an item')).toBe('api.spec.js > Cart > adds an item');
    const api = echo.hits.filter((hit) => hit.path.startsWith('/api/'));
    expect(api.map((hit) => [hit.path, hit.header, hit.kept]).sort()).toEqual([
      ['/api/add', headerOf(created?.ulid ?? '', keys.get('adds an item')), 'yes'],
      ['/api/remove', headerOf(created?.ulid ?? '', keys.get('removes an item')), 'yes'],
    ]);
  });

  it.skipIf(!browser)(
    'sets the global before the page loads, and sends the header with its requests',
    () => {
      const [created] = fake.runs();
      const key = keysOf(fake).get('shows the page');
      expect(key).toBe('page.spec.js > shows the page');
      const page = echo.hits.find((hit) => hit.path === '/page');
      expect(page?.header).toBe(headerOf(created?.ulid ?? '', key));
      const posted = echo.hits.find((hit) => hit.path === '/global');
      expect(JSON.parse(posted?.body ?? 'null')).toEqual({
        runUlid: created?.ulid,
        automationKey: key,
      });
      expect(posted?.header).toBe(headerOf(created?.ulid ?? '', key));
      const cross = echo.hits.filter((hit) => hit.path === '/cross');
      expect(cross.map((hit) => [hit.method, hit.header, hit.body])).toEqual([
        ['POST', undefined, 'cross'],
      ]);
    },
  );
});

describe('the test context in the jobs of one GitHub Actions workflow run', () => {
  it(
    'gives every job the shared run, and closes it for none of the later ones',
    async () => {
      const fake = await startFakeProbara({ token: 'prb_test_T0KEN_must_never_leak_42' });
      const echo = await startEcho();
      const workspace = await createWorkspace();
      try {
        const env = probaraEnv(fake.baseUrl, {
          ECHO_URL: echo.url,
          FIXTURE_BROWSER: 'false',
          GITHUB_ACTIONS: 'true',
          GITHUB_REPOSITORY: 'acme/shop',
          GITHUB_RUN_ID: '42',
        });
        for (let job = 1; job <= 2; job += 1) {
          const run = await workspace.playwright(
            [
              'test',
              '--config',
              CONFIG,
              '--trace=on',
              '--reporter=line,@probara/playwright-reporter',
            ],
            env,
          );
          expect(run.exitCode, run.stdout + run.stderr).toBe(0);
          expect(run.stderr).toMatch(/Attached [1-9]/);
          expect(run.stderr).not.toMatch(/\b409\b|Could not/);
          expect(fake.runs().map(({ state }) => state)).toEqual(['closed']);
        }
        const [shared] = fake.runs();
        const headers = echo.hits.filter((hit) => hit.path === '/api/add').map((hit) => hit.header);
        expect(headers).toHaveLength(2);
        for (const header of headers) expect(header).toContain(`run_ulid=${shared?.ulid ?? '-'};`);
        expect(fake.requestsTo('closeRun')).toEqual([]);
      } finally {
        echo.server.close();
        await fake.close();
        await workspace.remove();
      }
    },
    TIMEOUT,
  );
});

describe('the test context without reporter configuration', () => {
  let echo: Awaited<ReturnType<typeof startEcho>>;
  let workspace: Workspace;

  beforeEach(async () => {
    echo = await startEcho();
    workspace = await createWorkspace();
  });

  afterEach(async () => {
    echo.server.close();
    await workspace.remove();
  });

  it(
    'adds nothing and fails no test, with the reporter unconfigured or not registered',
    async () => {
      for (const reporter of ['line,@probara/playwright-reporter', 'line']) {
        const run = await workspace.playwright(
          ['test', '--config', CONFIG, `--reporter=${reporter}`],
          { ECHO_URL: echo.url, FIXTURE_BROWSER: 'false' },
        );
        expect(run.exitCode, run.stdout + run.stderr).toBe(0);
      }
      expect(echo.hits.map((hit) => [hit.path, hit.header, hit.kept]).sort()).toEqual([
        ['/api/add', undefined, 'yes'],
        ['/api/add', undefined, 'yes'],
        ['/api/remove', undefined, 'yes'],
        ['/api/remove', undefined, 'yes'],
      ]);
    },
    TIMEOUT,
  );
});
