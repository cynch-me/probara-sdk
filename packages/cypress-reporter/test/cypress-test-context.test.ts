/**
 * `@probara/cypress-reporter/test-context` in a real `cypress run`: the plugin opens the run at
 * the first test, and the page of the test gets the run and the very key the reporter sends the
 * test with, as the global and as the header of its requests.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureCypressBinaryOnce } from './support/cypress-binary.js';
import {
  createWorkspace,
  probaraEnv,
  TOKEN,
  writeProject,
  type CommandRun,
  type Workspace,
  outputOf,
} from './support/workspace.js';

const TIMEOUT = 300_000;
const SPEC = 'cypress/e2e/context.cy.js';

beforeAll(() => ensureCypressBinaryOnce());

interface Hit {
  path: string;
  header: string | undefined;
  body: string;
}

/** The backend of the app under test: records each request's path, header and body. */
async function startEcho(): Promise<{ url: string; hits: Hit[]; server: Server }> {
  const hits: Hit[] = [];
  const server = createServer((request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const header = request.headers['probara-test-context'];
      hits.push({
        path: request.url ?? '',
        header: typeof header === 'string' ? header : undefined,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      response.setHeader('access-control-allow-origin', '*');
      response.end('ok');
    });
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}`, hits, server };
}

function filesOf(echoUrl: string): Record<string, string> {
  return {
    'cypress/support/e2e.js': [
      "import '@probara/cypress-reporter/support';",
      "import '@probara/cypress-reporter/test-context';",
      '',
    ].join('\n'),
    'app/page.html': '<!doctype html><html><body><h1>Cart</h1></body></html>\n',
    [SPEC]: [
      "describe('Cart', () => {",
      "  it('adds an item', () => {",
      "    cy.visit('app/page.html');",
      '    cy.window().then((win) =>',
      `      win.fetch('${echoUrl}/global', { method: 'POST', body: JSON.stringify(win.__PROBARA_TEST_CONTEXT__ ?? null) }).then(() => null),`,
      '    );',
      '  });',
      '});',
      '',
    ].join('\n'),
  };
}

describe('a real cypress run with the test context', () => {
  let fake: FakeProbara;
  let echo: Awaited<ReturnType<typeof startEcho>>;
  let workspace: Workspace;
  let run: CommandRun;

  beforeAll(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    echo = await startEcho();
    workspace = await createWorkspace('project', { broken: false });
    await writeProject(workspace.dir, filesOf(echo.url));
    run = await workspace.cypress(
      ['--browser', 'electron', '--spec', SPEC],
      probaraEnv(fake.baseUrl),
    );
  }, TIMEOUT);

  afterAll(async () => {
    echo.server.close();
    await fake.close();
    await workspace.remove();
  });

  it('opens one run before the test, reports into it and closes it', () => {
    expect(run.exitCode, outputOf(run)).toBe(0);
    expect(fake.requestsTo('createRun')).toHaveLength(1);
    expect(fake.runs().map((created) => created.state)).toEqual(['closed']);
  });

  it('gives the page the run and the key of the reported result, as the global and the header', () => {
    const [created] = fake.runs();
    const key = fake.reports().flatMap((report) => report.results)[0]?.automationKey;
    expect(key).toBe(`${SPEC} > Cart adds an item`);
    const posted = echo.hits.find((hit) => hit.path === '/global');
    expect(JSON.parse(posted?.body ?? 'null')).toEqual({
      runUlid: created?.ulid,
      automationKey: key,
    });
    expect(posted?.header).toBe(
      `run_ulid=${created?.ulid ?? ''};automation_key=${encodeURIComponent(key ?? '')}`,
    );
  });
});
