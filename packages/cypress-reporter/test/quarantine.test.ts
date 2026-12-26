/**
 * Quarantine in a real `cypress run` started by `probara run`: Cypress lets no plugin change its exit
 * code, so the CLI does with the decision of the reporter. The config sets no `reporterOptions`.
 */
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CYPRESS_BIN, ensureCypressBinaryOnce } from './support/cypress-binary.js';
import {
  createWorkspace,
  outputOf,
  probaraEnv,
  TOKEN,
  writeProject,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const TIMEOUT = 120_000;

const FILES = {
  'cypress.config.js': `const { defineConfig } = require('cypress');
const { probaraNodeEvents } = require('@probara/cypress-reporter/setup');
module.exports = defineConfig({
  screenshotOnRunFailure: false,
  e2e: {
    supportFile: false,
    reporter: '@probara/cypress-reporter',
    setupNodeEvents: (on, config) => probaraNodeEvents(on, config),
  },
});
`,
  'cypress/e2e/pay.cy.js': "it('pays', () => { throw new Error('timeout'); });\n",
  'cypress/e2e/ship.cy.js': "it('ships', () => { throw new Error('no stock'); });\n",
};

let fake: FakeProbara;
let ws: Workspace;

beforeAll(async () => {
  await ensureCypressBinaryOnce();
  fake = await startFakeProbara({ token: TOKEN });
  fake.setStability('SHOP', {
    quarantined: [
      {
        caseDisplayId: 'SHOP-41',
        automationKey: 'cypress/e2e/pay.cy.js > pays',
        title: 'pays',
        parameters: null,
        status: 'flaky',
        source: 'automatic',
      },
    ],
  });
  ws = await createWorkspace('project', { broken: false });
  await writeProject(ws.dir, FILES);
}, TIMEOUT);

afterAll(async () => {
  await ws.remove();
  await fake.close();
});

function run(spec: string): Promise<CommandRun> {
  const command = [process.execPath, CYPRESS_BIN, 'run', '--spec', spec];
  return ws.probara(['run', '--', ...command], probaraEnv(fake.baseUrl));
}

describe('probara run -- cypress run', () => {
  it(
    'exits 0 when only a quarantined test failed, and still reports it as failed',
    async () => {
      const result = await run('cypress/e2e/pay.cy.js');
      expect(result.exitCode, outputOf(result)).toBe(0);
      expect(outputOf(result)).toContain('Exit code 0 instead of 1: only quarantined tests failed');
      expect(fake.reports().flatMap((report) => report.results)).toMatchObject([
        { status: 'failed', quarantined: true },
      ]);
    },
    TIMEOUT,
  );

  it(
    'keeps the exit code of Cypress when another test failed too',
    async () => {
      const result = await run('cypress/e2e/{pay,ship}.cy.js');
      expect(result.exitCode, outputOf(result)).not.toBe(0);
      expect(outputOf(result)).toContain('1 failure is not quarantined');
    },
    TIMEOUT,
  );
});
