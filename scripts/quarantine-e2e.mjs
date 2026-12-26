#!/usr/bin/env node
/**
 * Runs each test tool for real, with the packed packages, and compares the exit code of its command with
 * the one quarantine promises. Build first (`pnpm build`).
 *
 *   node scripts/quarantine-e2e.mjs [--tool jest,pytest] [--scenario only-quarantined] [--keep] [--verbose]
 *
 * Without PROBARA_BASE_URL it starts the fake Probara of `packages/test-support`. Against a real one,
 * set PROBARA_BASE_URL, PROBARA_API_TOKEN and PROBARA_PROJECT, then:
 *
 *   1. `--seed` reports each project once, without quarantine, and prints the automation keys.
 *   2. Turn quarantine on in the project and quarantine by hand every "pays by card" it printed.
 *   3. Run it without `--seed`.
 *
 * `--new-tests` checks the repeats of new tests instead: each tool reports its known tests, then a test
 * with a name never used before fails its first attempt and passes later. The command must exit 0; with
 * `--fail-on-flaky` it must not. Against a real Probara, first turn on "repeat new tests" in the stability
 * settings of the project, with "fail on flaky" off, and on for a second run with `--fail-on-flaky`.
 * The fake one needs neither: it runs both. pytest repeats through `--repeat-command` of `probara run`.
 *
 *   node scripts/quarantine-e2e.mjs --new-tests [--fail-on-flaky] [--tool jest,cypress]
 *
 * `--new-tests-broken` does the same with a new test that fails in every attempt: no command may exit 0,
 * whatever "fail on flaky" says.
 *
 *   node scripts/quarantine-e2e.mjs --new-tests-broken [--tool vitest,pytest]
 *
 * QUARANTINE_E2E_DIR is the folder of the projects (a temporary one by default).
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES = join(ROOT, 'packages');
const IS_WINDOWS = process.platform === 'win32';
/** Nothing listens on the discard port: Probara out of reach. */
const OFFLINE = 'http://127.0.0.1:9';
const QUARANTINED = 'pays by card';

const { values: flags } = parseArgs({
  options: {
    tool: { type: 'string' },
    scenario: { type: 'string' },
    seed: { type: 'boolean', default: false },
    'new-tests': { type: 'boolean', default: false },
    'new-tests-broken': { type: 'boolean', default: false },
    'fail-on-flaky': { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
  },
});

/** What fails besides the quarantined test (`quarantined`), and whether Probara answers. */
const SCENARIOS = {
  'only-quarantined': { fails: ['quarantined'], excused: true },
  'another-failure': { fails: ['quarantined', 'other'] },
  'not-quarantined': { fails: ['other'] },
  'probara-offline': { fails: ['quarantined'], env: { PROBARA_BASE_URL: OFFLINE } },
  'outside-a-test': { fails: ['quarantined', 'outside'] },
  'quarantine-off': { fails: ['quarantined'], env: { PROBARA_QUARANTINE: '0' } },
  'all-pass': { fails: [], excused: true },
  // With the fake Probara only: a real one asks GitHub about the job.
  'from-a-fork': {
    fails: ['quarantined'],
    excused: true,
    fakeOnly: true,
    env: {
      PROBARA_API_TOKEN: '',
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_REPOSITORY: 'acme/shop',
      GITHUB_TOKEN: 'ghs_e2e_job_token',
    },
  },
};

/** `expect` of a test that fails when the environment says so. */
const failing = (name, value = '1') => `process.env.E2E_FAILS?.includes('${name}') ? 0 : ${value}`;

/** The two tests of a tool with `describe`, `test` and `expect`, and a hook that fails on request. */
const cart = (importLine, { describe, hook }) => `${importLine}
${describe}('Cart', () => {
  test('adds an item', () => {
    expect(1).toBe(1);
  });
  test('${QUARANTINED}', () => {
    expect(${failing('quarantined')}).toBe(1);
  });
  test('ships abroad', () => {
    expect(${failing('other')}).toBe(1);
  });
});
${describe}('Stock', () => {
  ${hook}(() => {
    if (process.env.E2E_FAILS?.includes('outside')) throw new Error('the stock service is down');
  });
  test('counts', () => {
    expect(1).toBe(1);
  });
});
`;

/**
 * Each tool: its reporter, the key of the quarantined test, what is linked from the reporter's own
 * dependencies, its project and its command.
 */
const TOOLS = {
  playwright: {
    reporter: 'playwright-reporter',
    key: 'cart.spec.mjs > Cart > pays by card',
    links: ['@playwright/test'],
    files: {
      'playwright.config.mjs':
        "export default { testDir: 'tests', workers: 1, reporter: [['list'], ['@probara/playwright-reporter']] };\n",
      'tests/cart.spec.mjs': cart("import { expect, test } from '@playwright/test';", {
        describe: 'test.describe',
        hook: 'test.beforeAll',
      }),
    },
    command: ['playwright', 'test'],
    bin: '@playwright/test/cli.js',
  },
  jest: {
    reporter: 'jest-reporter',
    key: 'tests/cart.test.js > Cart pays by card',
    links: ['jest'],
    files: {
      'jest.config.cjs': "module.exports = { reporters: ['default', '@probara/jest-reporter'] };\n",
      'tests/cart.test.js': cart('', { describe: 'describe', hook: 'afterAll' }),
    },
    command: ['jest'],
    bin: 'jest/bin/jest.js',
  },
  vitest: {
    reporter: 'vitest-reporter',
    key: 'tests/cart.test.js > Cart > pays by card',
    links: ['vitest'],
    files: {
      'vitest.config.mjs':
        "export default { test: { reporters: ['default', '@probara/vitest-reporter'] } };\n",
      'tests/cart.test.js': cart("import { afterAll, describe, expect, test } from 'vitest';", {
        describe: 'describe',
        hook: 'afterAll',
      }),
    },
    command: ['vitest', 'run'],
    bin: 'vitest/vitest.mjs',
  },
  cypress: {
    reporter: 'cypress-reporter',
    key: 'cypress/e2e/cart.cy.js > Cart pays by card',
    links: ['cypress'],
    files: {
      'cypress.config.cjs': `const { defineConfig } = require('cypress');
const { probaraNodeEvents } = require('@probara/cypress-reporter/setup');
module.exports = defineConfig({
  video: false,
  screenshotOnRunFailure: false,
  expose: { fails: process.env.E2E_FAILS ?? '' },
  e2e: {
    supportFile: false,
    reporter: '@probara/cypress-reporter',
    setupNodeEvents(on, config) {
      return probaraNodeEvents(on, config);
    },
  },
});
`,
      'cypress/e2e/cart.cy.js': `const fails = (name) => Cypress.expose('fails').includes(name);
describe('Cart', () => {
  it('adds an item', () => {
    expect(1).to.equal(1);
  });
  it('${QUARANTINED}', () => {
    expect(fails('quarantined')).to.equal(false);
  });
  it('ships abroad', () => {
    expect(fails('other')).to.equal(false);
  });
});
describe('Stock', () => {
  before(() => {
    if (fails('outside')) throw new Error('the stock service is down');
  });
  it('counts', () => {
    expect(1).to.equal(1);
  });
});
`,
    },
    // Cypress lets no plugin change its exit code: the CLI does.
    command: ['probara', 'run', '--', 'cypress', 'run'],
    wrapped: 'cypress/bin/cypress',
    wrappedArgs: ['run'],
    probara: ['run'],
  },
  cucumber: {
    reporter: 'cucumber-reporter',
    key: 'features/cart.feature > Cart > pays by card',
    links: ['@cucumber/cucumber'],
    files: {
      'cucumber.mjs': "export default { format: ['@probara/cucumber-reporter'] };\n",
      'features/cart.feature': `Feature: Cart
  Scenario: adds an item
    Given "nothing" works
  Scenario: ${QUARANTINED}
    Given "quarantined" works
  Scenario: ships abroad
    Given "other" works
`,
      'features/support/steps.mjs': `import { AfterAll, Given } from '@cucumber/cucumber';
const fails = (name) => (process.env.E2E_FAILS ?? '').includes(name);
Given('{string} works', (name) => {
  if (fails(name)) throw new Error(\`\${name} does not work\`);
});
AfterAll(() => {
  if (fails('outside')) throw new Error('the stock service is down');
});
`,
    },
    command: ['cucumber-js'],
    bin: '@cucumber/cucumber/bin/cucumber.js',
  },
  pytest: {
    key: 'test_cart > test_pays_by_card',
    files: {
      'test_cart.py': `import os
import pytest

fails = os.environ.get("E2E_FAILS", "").split(",")

def test_adds_an_item():
    assert True

def test_pays_by_card():
    assert "quarantined" not in fails

def test_ships_abroad():
    assert "other" not in fails

@pytest.fixture(scope="module")
def stock():
    if "outside" in fails:
        raise RuntimeError("the stock service is down")

def test_counts(stock):
    assert True
`,
    },
    command: ['probara', 'run', '--junit', 'reports/junit.xml', '--', 'pytest'],
    python: ['-m', 'pytest', '-q', '--junitxml=reports/junit.xml'],
    probara: ['run', '--junit', 'reports/junit.xml'],
  },
};
/** The same reports, imported in a step of their own: a failure of the gate exits 3. */
TOOLS['pytest-import'] = {
  ...TOOLS.pytest,
  command: [
    'pytest',
    '||',
    'true;',
    'probara',
    'import',
    'junit',
    'reports/junit.xml',
    '--fail-on-failed-tests',
  ],
  probara: undefined,
  imports: ['import', 'junit', 'reports/junit.xml', '--fail-on-failed-tests'],
};

const FRESH = 'ships by drone';

/** The body of a test that fails until `marker` exists: its first attempt writes it. */
const failsOnce = (marker) => `if (!existsSync(${JSON.stringify(marker)})) {
    writeFileSync(${JSON.stringify(marker)}, '');
    throw new Error('the first attempt fails');
  }`;
const FAILS_ALWAYS = "throw new Error('every attempt fails');";
const FS = "import { existsSync, writeFileSync } from 'node:fs';";

/** What each tool that repeats needs on top of its project, and its file with the new test. */
const NEW_TESTS = {
  playwright: {
    files: {
      'playwright.config.mjs':
        "export default { testDir: 'tests', workers: 1, repeatEach: 11, reporter: [['list'], ['@probara/playwright-reporter', { repeatNewTests: true }]] };\n",
    },
    fresh: (name, fails) => ({
      'tests/fresh.spec.mjs': `${FS}
import { test } from '@playwright/test';
test('${name}', () => {
  ${fails}
});
`,
    }),
  },
  jest: {
    files: {
      'jest.config.cjs':
        "module.exports = { reporters: ['default', '@probara/jest-reporter'], setupFilesAfterEnv: ['@probara/jest-reporter/setup'] };\n",
    },
    fresh: (name, fails) => ({
      'tests/fresh.test.js': `const { existsSync, writeFileSync } = require('node:fs');
test('${name}', () => {
  ${fails}
});
`,
    }),
  },
  vitest: {
    fresh: (name, fails) => ({
      'tests/fresh.test.js': `${FS}
import { test } from 'vitest';
test('${name}', () => {
  ${fails}
});
`,
    }),
  },
  cypress: {
    files: {
      'cypress.config.cjs': TOOLS.cypress.files['cypress.config.cjs'].replace(
        'supportFile: false',
        "supportFile: 'cypress/support.js'",
      ),
      'cypress/support.js': "require('@probara/cypress-reporter/support');\n",
    },
    // The spec runs in the browser, where a variable outlives the attempt.
    fresh: (name, _fails, isBroken) => ({
      'cypress/e2e/fresh.cy.js': `let attempts = 0;
it('${name}', () => {
  attempts += 1;
  if (${isBroken ? 'attempts > 0' : 'attempts === 1'}) throw new Error('the first attempt fails');
});
`,
    }),
  },
  cucumber: {
    files: {
      'cucumber.mjs':
        "export default { format: ['@probara/cucumber-reporter'], plugin: ['@probara/cucumber-reporter/plugin'] };\n",
    },
    fresh: (name, fails) => ({
      'features/fresh.feature': `Feature: Fresh
  Scenario: ${name}
    Given the first attempt fails
`,
      'features/support/fresh.mjs': `${FS}
import { Given } from '@cucumber/cucumber';
Given('the first attempt fails', () => {
  ${fails}
});
`,
    }),
  },
  pytest: {
    fresh: (name, _fails, isBroken, marker) => ({
      'test_fresh.py': `import os

def test_${name.replaceAll(' ', '_')}():
    marker = ${JSON.stringify(marker)}
    first = not os.path.exists(marker)
    open(marker, "w").close()
    assert not ${isBroken ? 'True' : 'first'}
`,
    }),
    repeats: (python) => ['--repeat-command', `${python} -m pytest -q "{id}" --junitxml={report}`],
  },
};

function chosen(all, flag, name) {
  if (flag === undefined) return Object.keys(all);
  const names = flag.split(',');
  const unknown = names.find((one) => !Object.hasOwn(all, one));
  if (unknown !== undefined) {
    console.error(`Unknown ${name} "${unknown}". Use one of: ${Object.keys(all).join(', ')}`);
    process.exit(2);
  }
  return names;
}

function run(command, args, { cwd, env = process.env, shell = false } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, env, shell });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', fail);
    child.on('close', (code, signal) => done({ code: code ?? signal, output }));
  });
}

const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));

function link(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  if (!existsSync(to)) symlinkSync(realpathSync(from), to, 'junction');
}

const packed = new Map();
/** What npm would install of a package of this repository: its tarball, extracted. */
async function pack(name, dir) {
  if (packed.has(name)) return packed.get(name);
  const into = join(dir, name);
  mkdirSync(into, { recursive: true });
  const { code, output } = await run('pnpm', ['pack', '--pack-destination', `"${into}"`], {
    cwd: join(PACKAGES, name),
    shell: true,
  });
  const tarball = readdirSync(into).find((file) => file.endsWith('.tgz'));
  if (code !== 0 || tarball === undefined) throw new Error(`pnpm pack ${name}:\n${output}`);
  const extracted = await run('tar', ['-xzf', tarball], { cwd: into });
  if (extracted.code !== 0) throw new Error(`tar ${tarball}:\n${extracted.output}`);
  packed.set(name, join(into, 'package'));
  return packed.get(name);
}

/** Installs a package of this repository and what it depends on into a project. */
async function install(name, project, tarballs) {
  const target = join(project, 'node_modules', '@probara', name);
  if (existsSync(target)) return;
  cpSync(await pack(name, tarballs), target, { recursive: true });
  for (const dependency of Object.keys(manifestOf(target).dependencies ?? {})) {
    if (dependency.startsWith('@probara/')) {
      await install(dependency.slice('@probara/'.length), project, tarballs);
    } else {
      link(
        join(PACKAGES, name, 'node_modules', dependency),
        join(project, 'node_modules', dependency),
      );
    }
  }
}

/** The fake Probara, straight from its TypeScript. */
async function startFake() {
  registerHooks({
    resolve(specifier, context, next) {
      const isSource =
        specifier.startsWith('.') && context.parentURL?.includes('/test-support/src/');
      return next(isSource ? specifier.replace(/\.js$/, '.ts') : specifier, context);
    },
  });
  const source = join(PACKAGES, 'test-support', 'src', 'fake-probara.ts');
  const { startFakeProbara } = await import(pathToFileURL(source).href);
  return startFakeProbara({ token: 'prb_e2e_token' });
}

/** Only what a CI job would have: no variable of this machine's own CI or Probara leaks in. */
function environment(extra) {
  const own = Object.entries(process.env).filter(
    ([name]) => !/^(?:PROBARA_|GITHUB_|CI$|GITLAB_|E2E_|NODE_OPTIONS$|VITEST)/.test(name),
  );
  return { ...Object.fromEntries(own), NO_COLOR: '1', ...extra };
}

const cli = (project) => join(project, 'node_modules', '@probara', 'cli', 'dist', 'cli.js');

async function runTool(tool, project, env, repeats) {
  const node = process.execPath;
  const python = IS_WINDOWS ? 'python' : 'python3';
  const options = { cwd: project, env };
  if (tool.imports !== undefined) {
    const tests = await run(python, tool.python, options);
    const imported = await run(node, [cli(project), ...tool.imports], options);
    return { code: imported.code, output: tests.output + imported.output };
  }
  if (tool.python !== undefined) {
    const args = [...tool.probara, ...(repeats?.(python) ?? []), '--', python, ...tool.python];
    return run(node, [cli(project), ...args], options);
  }
  if (tool.wrapped !== undefined) {
    const bin = join(project, 'node_modules', tool.wrapped);
    return run(
      node,
      [cli(project), ...tool.probara, '--', node, bin, ...tool.wrappedArgs],
      options,
    );
  }
  return run(node, [join(project, 'node_modules', tool.bin), ...tool.command.slice(1)], options);
}

const isReal = process.env.PROBARA_BASE_URL !== undefined;
if (isReal && !(process.env.PROBARA_API_TOKEN && process.env.PROBARA_PROJECT)) {
  console.error('PROBARA_BASE_URL needs PROBARA_API_TOKEN and PROBARA_PROJECT too');
  process.exit(2);
}
if (!isReal && flags.seed) {
  console.error('--seed is for a real Probara: set PROBARA_BASE_URL');
  process.exit(2);
}
const isBroken = flags['new-tests-broken'];
const withNewTests = flags['new-tests'] || isBroken;
if (flags['new-tests'] && isBroken) {
  console.error('Give --new-tests or --new-tests-broken, not both');
  process.exit(2);
}
if (flags['fail-on-flaky'] && !flags['new-tests']) {
  console.error('--fail-on-flaky goes with --new-tests');
  process.exit(2);
}
if (withNewTests && (flags.seed || flags.scenario !== undefined)) {
  console.error('--new-tests and --new-tests-broken take neither --seed nor --scenario');
  process.exit(2);
}
const toolNames = chosen(withNewTests ? NEW_TESTS : TOOLS, flags.tool, 'tool');
const scenarioNames = flags.seed
  ? ['quarantine-off']
  : chosen(SCENARIOS, flags.scenario, 'scenario').filter(
      (name) => !isReal || SCENARIOS[name].fakeOnly !== true,
    );
const parent = resolve(process.env.QUARANTINE_E2E_DIR ?? tmpdir());
mkdirSync(parent, { recursive: true });
const root = realpathSync(mkdtempSync(join(parent, 'probara-quarantine-')));
const fake = isReal ? undefined : await startFake();
const code = process.env.PROBARA_PROJECT ?? 'SHOP';
const credentials = {
  PROBARA_BASE_URL: process.env.PROBARA_BASE_URL ?? fake.baseUrl,
  PROBARA_API_TOKEN: process.env.PROBARA_API_TOKEN ?? 'prb_e2e_token',
  PROBARA_PROJECT: code,
};
fake?.acceptForks(code);

let workflowRun = 4241;
const failures = [];

function writeFiles(project, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), content);
  }
}

/** One line per command; the output too when the exit code is not the promised one. */
function report(toolName, name, isExcused, { code: exitCode, output }) {
  const isRight = isExcused ? exitCode === 0 : exitCode !== 0;
  console.log(
    `${isRight ? 'ok  ' : 'FAIL'} ${toolName.padEnd(14)} ${name.padEnd(17)} exit ${String(exitCode).padEnd(3)} (expected ${isExcused ? '0' : 'not 0'})  ${TOOLS[toolName].command.join(' ')}`,
  );
  if (!isRight) failures.push(`${toolName} ${name}`);
  if (flags.verbose || !isRight) console.log(output);
}

async function checkNewTests(toolName, project) {
  const tool = TOOLS[toolName];
  const { files = {}, fresh, repeats } = NEW_TESTS[toolName];
  const start = (name, extra) =>
    runTool(
      tool,
      project,
      environment({
        ...credentials,
        PROBARA_RUN_NAME: `new tests e2e: ${toolName}, ${name}`,
        ...extra,
      }),
      repeats,
    );
  const known = await start('known tests', { PROBARA_REPEAT_NEW_TESTS: '0' });
  if (known.code !== 0) {
    report(toolName, 'known-tests', true, known);
    return;
  }
  const knownTests = (fake?.reports() ?? [])
    .flatMap(({ results }) => results)
    .map(({ automationKey }, index) => ({
      caseDisplayId: `${code}-${String(index + 1)}`,
      automationKey,
    }));
  // Only now: Playwright's own `repeatEach` would run the known tests again too.
  writeFiles(project, files);
  for (const failOnFlaky of isReal ? [flags['fail-on-flaky']] : [false, true]) {
    fake?.setStability(code, { knownTests, repeatNewTests: { enabled: true, failOnFlaky } });
    const id = `${Date.now().toString(36)}${failOnFlaky ? 'f' : 'p'}`;
    const marker = join(project, `first-attempt-${id}`);
    const fails = isBroken ? FAILS_ALWAYS : failsOnce(marker);
    writeFiles(project, fresh(`${FRESH} ${id}`, fails, isBroken, marker));
    const name = `new-test${isBroken ? '-broken' : ''}${failOnFlaky ? '-strict' : ''}`;
    report(toolName, name, !failOnFlaky && !isBroken, await start(name));
  }
}

try {
  for (const toolName of toolNames) {
    const tool = TOOLS[toolName];
    const project = join(root, toolName);
    writeFiles(project, tool.files);
    writeFileSync(join(project, 'package.json'), '{ "private": true }\n');
    if (tool.reporter !== undefined) await install(tool.reporter, project, join(root, 'packed'));
    if (tool.bin === undefined) await install('cli', project, join(root, 'packed'));
    for (const name of tool.links ?? []) {
      link(
        join(PACKAGES, tool.reporter, 'node_modules', name),
        join(project, 'node_modules', name),
      );
    }
    if (withNewTests) {
      await checkNewTests(toolName, project);
      continue;
    }
    fake?.setStability(code, {
      quarantined: [
        {
          caseDisplayId: `${code}-41`,
          automationKey: tool.key,
          title: QUARANTINED,
          parameters: null,
          status: 'flaky',
          source: 'automatic',
        },
      ],
    });
    if (flags.seed) console.log(`${toolName}: quarantine "${tool.key}"`);
    for (const name of scenarioNames) {
      const scenario = SCENARIOS[name];
      const ended = await runTool(
        tool,
        project,
        environment({
          ...credentials,
          PROBARA_RUN_NAME: `quarantine e2e: ${toolName}, ${name}`,
          E2E_FAILS: scenario.fails.join(','),
          // Each command is a workflow run of its own: a closed run takes no more reports.
          ...(scenario.fakeOnly === true ? { GITHUB_RUN_ID: String((workflowRun += 1)) } : {}),
          ...scenario.env,
        }),
      );
      if (!flags.seed) report(toolName, name, scenario.excused === true, ended);
      else if (flags.verbose) console.log(ended.output);
    }
  }
} finally {
  await fake?.close();
  if (flags.keep) console.log(`Kept ${root}`);
  else rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
if (failures.length > 0) {
  console.error(`${failures.length} exit codes are not the promised ones: ${failures.join('; ')}`);
  process.exitCode = 1;
}
