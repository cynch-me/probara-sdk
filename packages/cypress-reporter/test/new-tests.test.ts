/**
 * `repeatNewTests` in a real `cypress run`: the support file repeats each test Probara does not know,
 * as attempts of that test, and the exit code follows them.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { CYPRESS_BIN, ensureCypressBinaryOnce } from './support/cypress-binary.js';
import {
  createWorkspace,
  outputOf,
  probaraEnv,
  TOKEN,
  writeProject,
  type Workspace,
} from './support/workspace.js';

const TIMEOUT = 120_000;
const SUPPORT = "require('@probara/cypress-reporter/support');\n";

const FILES = {
  'cypress.config.js': `const { defineConfig } = require('cypress');
const { probaraNodeEvents } = require('@probara/cypress-reporter/setup');
module.exports = defineConfig({
  screenshotOnRunFailure: false,
  e2e: {
    reporter: '@probara/cypress-reporter',
    setupNodeEvents: (on, config) => probaraNodeEvents(on, config),
  },
});
`,
  'cypress/support/e2e.js': SUPPORT,
  'cypress/e2e/new.cy.js': `let runs = 0;
let hooks = 0;
it('known', () => {});
it('flaky', () => {
  runs += 1;
  if (runs !== 2) throw new Error('only the second run passes');
});
it('SHOP-7 linked by its title', () => {});
it('linked by the helper', () => {
  probara.id('SHOP-8');
});
it('SHOP-9 linked to a new case by its title', () => {});
it('linked to a new case by the helper', () => {
  probara.id('SHOP-10');
});
it('opts out', () => {
  probara.noRepeat();
});
it.skip('skipped', () => {});
describe('with a hook', () => {
  beforeEach(() => {
    hooks += 1;
  });
  it('steady', () => {
    expect(hooks).to.be.greaterThan(0);
  });
});
describe('one page for every test', { testIsolation: false }, () => {
  it('shares it', () => {});
});
`,
  'cypress/e2e/hooks.cy.js': `let before = 0;
let after = 0;
describe('before each', () => {
  beforeEach(() => {
    before += 1;
    if (before === 3) throw new Error('the third time');
  });
  it('breaks late', () => {});
  it('still runs after it', () => {});
});
describe('after each', () => {
  afterEach(() => {
    after += 1;
    if (after === 2) throw new Error('the second time');
  });
  it('breaks once', () => {});
});
`,
  'cypress/e2e/after-each-last.cy.js': `let after = 0;
describe('after each', () => {
  afterEach(() => {
    after += 1;
    if (after === 3) throw new Error('the third time');
  });
  it('breaks last', () => {});
  it('still runs after it', () => {});
});
`,
  'cypress/e2e/after-each-always.cy.js': `describe('after each', () => {
  afterEach(() => {
    throw new Error('every time');
  });
  it('always breaks', () => {});
});
`,
  'cypress/e2e/after-all.cy.js': `describe('after all', () => {
  after(() => {
    throw new Error('the suite does not close');
  });
  it('adds', () => {});
});
`,
  'cypress/e2e/before-each-always.cy.js': `describe('before each', () => {
  beforeEach(() => {
    throw new Error('every time');
  });
  it('always breaks', () => {});
});
`,
  'cypress/e2e/hangs.cy.js': "it('hangs', () => { cy.get('#nothing', { timeout: 300 }); });\n",
  'cypress/e2e/skips.cy.js': `let runs = 0;
it('fails and then skips', function () {
  runs += 1;
  if (runs > 1) this.skip();
  throw new Error('no');
});
`,
  'cypress/e2e/last.cy.js': `let runs = 0;
it('fails the last time', () => {
  runs += 1;
  if (runs === 3) throw new Error('no');
});
`,
  'cypress/e2e/broken.cy.js': "it('never works', () => { throw new Error('no'); });\n",
};

let fake: FakeProbara;
let ws: Workspace;

/** The project repeats new tests twice, and knows `known`. */
function stability(repeatNewTests: { failOnFlaky?: boolean; faultyMinTests?: number } = {}): void {
  fake.setStability('SHOP', {
    knownTests: [
      { caseDisplayId: 'SHOP-1', automationKey: 'cypress/e2e/new.cy.js > known' },
      { caseDisplayId: 'SHOP-7', automationKey: null },
      { caseDisplayId: 'SHOP-8', automationKey: null },
    ],
    repeatNewTests: {
      enabled: true,
      steps: [{ underMs: 300_000, repeats: 2 }],
      ...repeatNewTests,
    },
  });
}

beforeAll(async () => {
  await ensureCypressBinaryOnce();
  ws = await createWorkspace('project', { broken: false });
  await writeProject(ws.dir, FILES);
}, TIMEOUT);

afterAll(async () => {
  await ws.remove();
});

beforeEach(async () => {
  fake = await startFakeProbara({ token: TOKEN });
  stability();
  return () => fake.close();
});

async function run(spec: string, env: Record<string, string> = {}, { wrapped = true } = {}) {
  const args = ['--spec', `cypress/e2e/${spec}.cy.js`];
  const environment = { ...probaraEnv(fake.baseUrl), ...env };
  const result = wrapped
    ? await ws.probara(['run', '--', process.execPath, CYPRESS_BIN, 'run', ...args], environment)
    : await ws.cypress(args, environment);
  const attempts: Record<string, string[]> = {};
  for (const { automationKey, caseDisplayId, status, attempt, repeat } of fake
    .reports()
    .flatMap((report) => report.results)) {
    const name = automationKey?.split(' > ').at(-1) ?? caseDisplayId ?? '?';
    (attempts[name] ??= []).push(`${status} ${String(attempt)} ${repeat ?? '-'}`);
  }
  return { ...result, output: outputOf(result), attempts };
}

describe('the new tests of a cypress run', () => {
  it(
    'run again and pass when any attempt passed; the others run once',
    async () => {
      const { exitCode, output, attempts } = await run('new');
      expect(exitCode, output).toBe(0);
      const steady = ['passed 1 new_test', 'passed 2 new_test', 'passed 3 new_test'];
      expect(attempts).toEqual({
        known: ['passed 1 -'],
        // The last attempt failed, and is reported so.
        flaky: ['failed 1 new_test', 'passed 2 new_test', 'failed 3 new_test'],
        'with a hook steady': steady,
        'linked by its title': ['passed 1 -'],
        'linked by the helper': ['passed 1 -'],
        'linked to a new case by its title': steady,
        'linked to a new case by the helper': steady,
        'opts out': ['passed 1 -'],
        'one page for every test shares it': ['passed 1 -'],
        skipped: ['skipped 1 -'],
      });
    },
    TIMEOUT,
  );

  it(
    'are judged with their hooks, each failure where it happened',
    async () => {
      const { exitCode, output, attempts } = await run('hooks');
      expect(exitCode, output).toBe(0);
      expect(attempts).toEqual({
        'before each breaks late': ['passed 1 new_test', 'passed 2 new_test', 'failed 3 new_test'],
        'before each still runs after it': [
          'passed 1 new_test',
          'passed 2 new_test',
          'passed 3 new_test',
        ],
        'after each breaks once': ['passed 1 new_test', 'failed 2 new_test', 'passed 3 new_test'],
      });
    },
    TIMEOUT,
  );

  it.each([true, false])(
    'pass when only the after each of the last repeat fails (probara run: %s)',
    async (wrapped) => {
      const { exitCode, output, attempts } = await run('after-each-last', {}, { wrapped });
      expect(exitCode, output).toBe(0);
      expect(attempts).toEqual({
        'after each breaks last': ['passed 1 new_test', 'passed 2 new_test', 'failed 3 new_test'],
        'after each still runs after it': [
          'passed 1 new_test',
          'passed 2 new_test',
          'passed 3 new_test',
        ],
      });
    },
    TIMEOUT,
  );

  it(
    'fail when the after each of the last repeat fails and a flaky one fails the job',
    async () => {
      stability({ failOnFlaky: true });
      const { exitCode, output } = await run('after-each-last');
      expect(exitCode, output).toBeGreaterThan(0);
    },
    TIMEOUT,
  );

  it.each([
    ['after-each-always', true],
    ['after-each-always', false],
    ['after-all', true],
    ['after-all', false],
  ])(
    'fail the run when a hook fails for good: %s (probara run: %s)',
    async (spec, wrapped) => {
      const { exitCode, output } = await run(spec, {}, { wrapped });
      expect(exitCode, output).toBeGreaterThan(0);
    },
    TIMEOUT,
  );

  it(
    'repeat too when a visit to another origin loads the spec again',
    async () => {
      const server = createServer((_, response) => {
        response.setHeader('content-type', 'text/html').end('<p>shop</p>');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      onTestFinished(() => void server.close());
      const { port } = server.address() as AddressInfo;
      const page = (host: string) => `http://${host}:${String(port)}/`;
      await writeProject(ws.dir, {
        'cypress/e2e/origins.cy.js': `it('one', () => { cy.visit('${page('127.0.0.1')}'); });
it('two', () => { cy.visit('${page('localhost')}'); });
`,
      });
      const { exitCode, output, attempts } = await run('origins');
      expect(exitCode, output).toBe(0);
      const three = ['passed 1 new_test', 'passed 2 new_test', 'passed 3 new_test'];
      expect(attempts).toEqual({ one: three, two: three });
    },
    TIMEOUT,
  );

  it(
    'fail the run when the project says a flaky one does',
    async () => {
      stability({ failOnFlaky: true });
      const { exitCode, output, attempts } = await run('new');
      expect(exitCode, output).toBe(1);
      expect(output).toContain('The exit code stays 1');
      expect(attempts.flaky).toEqual([
        'failed 1 new_test',
        'passed 2 new_test',
        'failed 3 new_test',
      ]);
    },
    TIMEOUT,
  );

  it.each([
    ['broken', {}],
    ['broken', { CYPRESS_RETRIES: '1' }],
    ['before-each-always', {}],
    ['hangs', {}],
    ['skips', {}],
  ])(
    'fail the run when no attempt is known to have passed: %s %j',
    async (spec, env) => {
      const { exitCode, output, attempts } = await run(spec, env);
      expect(exitCode, output).toBeGreaterThan(0);
      expect(output).not.toContain('failed and then passed');
      expect(JSON.stringify(attempts)).not.toContain('passed');
    },
    TIMEOUT,
  );

  it(
    'pass when only the last attempt failed',
    async () => {
      const { exitCode, output } = await run('last');
      expect(exitCode, output).toBe(0);
    },
    TIMEOUT,
  );

  it(
    'fail when no attempt passed',
    async () => {
      const { exitCode, attempts } = await run('broken');
      expect(exitCode).toBe(1);
      expect(attempts['never works']).toEqual([
        'failed 1 new_test',
        'failed 2 new_test',
        'failed 3 new_test',
      ]);
    },
    TIMEOUT,
  );

  it(
    'run once when too many look new, and when the option is off',
    async () => {
      stability({ faultyMinTests: 1 });
      expect((await run('new')).attempts['with a hook steady']).toEqual(['passed 1 -']);
      stability();
      const off = await run('new', { PROBARA_REPEAT_NEW_TESTS: '0' });
      expect(off.attempts['with a hook steady']).toEqual(['passed 1 -', 'passed 1 -']);
      expect(fake.requestsTo('knownTests')).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    'run once without the support file, with one warning',
    async () => {
      await writeProject(ws.dir, { 'cypress/support/e2e.js': '' });
      try {
        const { output, attempts } = await run('broken');
        expect(attempts['never works']).toEqual(['failed 1 -']);
        expect(output.split('Repeating new tests needs the support file')).toHaveLength(2);
      } finally {
        await writeProject(ws.dir, { 'cypress/support/e2e.js': SUPPORT });
      }
    },
    TIMEOUT,
  );
});
