/**
 * The `setupNodeEvents` plugin, on a fake of what Cypress hands it, against a fake Probara.
 *
 * The plugin runs in its own process, and it is where the Probara run lives: it writes the marker
 * the reporter process looks for, collects what the reporter handed over at `after:spec` (with the
 * video of the spec on its failed results), and sends and closes the run at `after:run`.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import type { ReportRequest } from '@probara/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openLines, removeSession, writeJson, resultsFile, sessionDir } from './session-files.js';
import { resetRun } from './run.js';
import { probaraNodeEvents } from './setup.js';
import { VERSION } from './version.js';
import {
  fakePlugin,
  type FakePlugin,
  type PluginEventResults,
} from '../test/support/cypress-fakes.js';

const TOKEN = 'prb_test_T0KEN_must_never_leak_42';
const SPEC = 'cypress/e2e/cart.cy.js';

/** Where the plugin of this process meets the reporter process (its parent, here). */
const DIR = sessionDir(process.ppid);

/** Every line the plugin logged, on every level. */
function capturingLogger() {
  const lines: string[] = [];
  const write = (level: string) => (message: string) => {
    lines.push(`${level}: ${message}`);
  };
  return {
    lines,
    logger: {
      debug: write('debug'),
      info: write('info'),
      warn: write('warn'),
      error: write('error'),
    },
  };
}

let fake: FakeProbara;
let log: ReturnType<typeof capturingLogger>;

/** A plugin configured against the fake Probara, with the reporter options set. */
function plugin(options: Record<string, unknown> = {}, config = {}): FakePlugin {
  const events = fakePlugin(config);
  events.config.reporterOptions = {
    projectId: 'SHOP',
    logger: log.logger,
    env: { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'SHOP', PROBARA_BASE_URL: fake.baseUrl },
    ...options,
  };
  return events;
}

/** What the reporter process would have handed over for `spec`. */
function handedOver(spec: string, results: readonly Record<string, unknown>[], ignored = 0): void {
  writeJson(DIR, resultsFile(spec), { spec, results, ignored });
}

/** Every entry Probara received: its key, its case, and its status. */
function entriesOf(probara: FakeProbara): Record<string, string[]> {
  const entries: Record<string, string[]> = {};
  for (const result of probara.reports().flatMap((report: ReportRequest) => report.results)) {
    const label = `${result.automationKey ?? '?'} | ${result.caseDisplayId ?? '-'}`;
    (entries[label] ??= []).push(result.status);
  }
  return entries;
}

/** One result, as a reporter of this package would hand it over, with the test it is of. */
function resultOf(key: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    test: JSON.stringify([SPEC, key]),
    input: {
      identity: { file: SPEC, titlePath: [key] },
      status,
      suitePath: [SPEC],
      ...extra,
    },
  };
}

beforeEach(async () => {
  resetRun();
  log = capturingLogger();
  fake = await startFakeProbara({ token: TOKEN });
});

afterEach(async () => {
  resetRun();
  await fake.close();
});

describe('probaraNodeEvents', () => {
  it('registers every event of a run, once, and returns the config it was given', () => {
    const events = plugin();
    const config = events.config;
    expect(probaraNodeEvents(events.on, config)).toBe(config);
    expect(probaraNodeEvents(events.on, config)).toBe(config);
    // Cypress loads the config twice in a run that fails to start: the events then fire twice.
    for (const name of [
      'before:run',
      'before:spec',
      'after:screenshot',
      'after:spec',
      'after:run',
    ]) {
      expect(events.count(name)).toBe(2);
    }
    expect(events.task('probara')).toBeTypeOf('function');
  });

  it('never throws, whatever it is given', () => {
    const events = plugin();
    expect(() => probaraNodeEvents(events.on, undefined as unknown as never)).not.toThrow();
    expect(() => probaraNodeEvents(undefined as never, events.config)).not.toThrow();
    expect(log.lines.join('\n')).not.toContain(TOKEN);
  });

  it('reads its options out of a cypress-multi-reporters configuration, as the reporter process does', async () => {
    // With cypress-multi-reporters the plugin is handed its whole configuration, and this
    // reporter's options sit under camelCase(name) + 'ReporterOptions'. Reading it raw resolves no
    // options at all, and the run this plugin owns reports nothing. The environment keeps the token
    // and the Probara to talk to, and drops the project, so the wrapped `projectId` is the only
    // thing that can configure the run: what it configures is what this run must do.
    const events = plugin({ env: { PROBARA_API_TOKEN: TOKEN, PROBARA_BASE_URL: fake.baseUrl } });
    events.config.reporterOptions = {
      reporterEnabled: 'spec, @probara/cypress-reporter',
      probaraCypressReporterReporterOptions: events.config.reporterOptions as Record<
        string,
        unknown
      >,
    };
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });
    await events.emit('before:spec', { relative: SPEC });
    handedOver(SPEC, [resultOf('Cart adds an item', 'passed')]);
    await events.emit(
      'after:spec',
      { relative: SPEC },
      { stats: { tests: 1, failures: 0 }, video: null },
    );
    await events.emit('after:run', { totalDuration: 1 });

    expect(log.lines.filter((line) => line.includes('unknown option'))).toEqual([]);
    expect(entriesOf(fake)).toEqual({ [`${SPEC} > Cart adds an item | -`]: ['passed'] });
    expect(fake.runs().map((created) => created.state)).toEqual(['closed']);
  });

  it('leaves the marker the reporter process looks for, with the browser of the run', async () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });

    // What the reporter process reads to know it has a plugin, and which browser this run used.
    // The file the two processes meet in, read the way the reporter process reads it.
    const marker = JSON.parse(readFileSync(`${DIR}/plugin.json`, 'utf8')) as {
      version: string;
    };
    expect(marker.version).toBe(VERSION);
    // And the browser the run uses, which every result of the reporter carries as a parameter.
    expect(JSON.parse(readFileSync(`${DIR}/browser.json`, 'utf8'))).toEqual({
      name: 'electron',
    });
  });

  it('leaves no marker when it reports nothing, so the reporter process never hands it results', async () => {
    // Reporting is off for the plugin (no token, no results file): a marker would tell the reporter
    // process a plugin sends its results, and nobody would.
    removeSession(DIR);
    const events = plugin({ env: { PROBARA_PROJECT: 'SHOP', PROBARA_BASE_URL: fake.baseUrl } });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });
    expect(existsSync(`${DIR}/plugin.json`)).toBe(false);
  });

  it('starts from an empty session: what a crashed run of the same pid left is never sent', async () => {
    // A run that died before its `after:run` left its results behind, and a pid is taken again.
    handedOver(SPEC, [resultOf('Cart adds an item', 'passed')]);
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });
    await events.emit('before:spec', { relative: SPEC });
    await events.emit(
      'after:spec',
      { relative: SPEC },
      { stats: { tests: 0, failures: 0 }, video: null },
    );
    await events.emit('after:run', { totalDuration: 1 });

    expect(entriesOf(fake)).toEqual({});
  });

  it.skipIf(process.platform === 'win32')('keeps the session to the user that runs Cypress', () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    expect(statSync(DIR).mode & 0o777).toBe(0o700);
  });

  it('sends the results the reporter handed over, in one closed run', async () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });
    await events.emit('before:spec', { relative: SPEC });
    handedOver(SPEC, [
      resultOf('Cart adds an item', 'passed'),
      resultOf('Cart fails on purpose', 'failed'),
    ]);
    await events.emit('after:spec', { relative: SPEC }, {
      stats: { tests: 2, failures: 1 },
      video: null,
    } satisfies PluginEventResults['after:spec'][1]);
    await events.emit('after:run', { totalDuration: 1 });

    expect(entriesOf(fake)).toEqual({
      [`${SPEC} > Cart adds an item | -`]: ['passed'],
      [`${SPEC} > Cart fails on purpose | -`]: ['failed'],
    });
    expect(fake.runs().map((created) => created.state)).toEqual(['closed']);
    expect(log.lines.filter((line) => line.startsWith('info: Sending '))).toEqual([
      'info: Sending 2 results of 2 tests (1 passed, 1 failed, 0 skipped, 0 blocked)',
    ]);
  });

  it('counts the results probara.ignore() left out, in the line it logs', async () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: SPEC });
    handedOver(SPEC, [resultOf('Cart adds an item', 'passed')], 3);
    await events.emit(
      'after:spec',
      { relative: SPEC },
      { stats: { tests: 1, failures: 0 }, video: null },
    );
    await events.emit('after:run', { totalDuration: 1 });

    expect(log.lines.filter((line) => line.startsWith('info: Sending '))).toEqual([
      'info: Sending 1 result of 1 test (1 passed, 0 failed, 0 skipped, 0 blocked); 3 ignored with probara.ignore()',
    ]);
  });

  it('attaches the video of the spec to every failed result of it, and to no passing one', async () => {
    const events = plugin({ attachVideos: true });
    probaraNodeEvents(events.on, events.config);
    const video = `${DIR}/cart.cy.js.mp4`;
    writeFileSync(video, 'a video');
    await events.emit('before:spec', { relative: SPEC });
    handedOver(SPEC, [
      resultOf('Cart fails on purpose', 'failed'),
      resultOf('Cart adds an item', 'passed'),
    ]);
    await events.emit(
      'after:spec',
      { relative: SPEC },
      { stats: { tests: 2, failures: 1 }, video },
    );
    await events.emit('after:run', { totalDuration: 1 });

    expect(fake.stagedFiles().filter((file) => file.type === 'video/mp4')).toHaveLength(1);
  });

  it('reports one failed result for a spec that ran no test at all', async () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: 'cypress/e2e/broken.cy.js' });
    // Cypress builds no reporter for a spec it cannot parse: no results, one failure.
    await events.emit(
      'after:spec',
      { relative: 'cypress/e2e/broken.cy.js' },
      {
        stats: { tests: 0, failures: 1 },
        video: null,
      },
    );
    await events.emit('after:run', { totalDuration: 1 });

    expect(entriesOf(fake)).toEqual({
      'cypress/e2e/broken.cy.js > Spec failed to run | -': ['failed'],
    });
  });

  it('names the run it creates, and leaves an interactive one open', async () => {
    const events = plugin({}, { isInteractive: true });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: SPEC });
    handedOver(SPEC, [resultOf('Cart adds an item', 'passed')]);
    await events.emit(
      'after:spec',
      { relative: SPEC },
      { stats: { tests: 1, failures: 0 }, video: null },
    );
    await events.emit('after:run', { totalDuration: 1 });

    expect(fake.runs().map((created) => created.state)).toEqual(['open']);
    expect(log.lines.filter((line) => line.startsWith('info: The run'))).toEqual([
      expect.stringMatching(
        /^info: The run R-1 of SHOP stays open: close it in Probara, or with probara run close --project SHOP --run-ulid [0-9A-Z]{26}$/,
      ),
    ]);
  });

  it('never throws in a cypress open session, where the run events carry no results', async () => {
    // `cypress open` builds no reporter, and fires `before:spec`, `after:spec` and `after:run` only
    // with `experimentalInteractiveRunEvents`, without their results (Cypress's after:spec docs).
    const events = plugin({}, { isInteractive: true });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: SPEC });
    await events.emit('after:spec', { relative: SPEC }, undefined);
    await events.emit('after:run', undefined);

    expect(fake.runs()).toEqual([]);
    expect(log.lines.filter((line) => !line.startsWith('debug:'))).toEqual([]);
  });

  it('exposes what the browser side of the run needs, before Cypress sends it anywhere', async () => {
    const runUlid = fake.seedRun({
      cases: [
        {
          caseDisplayId: 'SHOP-12',
          automationKey: 'cypress/e2e/cart.cy.js > Cart adds an item',
        },
      ],
    });
    const events = plugin({ runCasesOnly: true, run: { ulid: runUlid } });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: SPEC });

    // Cypress sends the browser what `config.expose` holds when `setupNodeEvents` returns, and the
    // cases of the run can only be read after that: the browser gets the flag, and asks.
    expect(events.config.expose).toEqual({
      probara: {
        version: VERSION,
        captureOutput: false,
        runCasesOnly: true,
        snap: true,
        repeatNewTests: true,
      },
    });
    // Read once, whatever the number of specs.
    await events.emit('before:spec', { relative: 'cypress/e2e/other.cy.js' });
    expect(fake.requestsTo('caseKeys')).toHaveLength(1);
    expect(runUlid).toMatch(/^[0-9A-Z]{26}$/);
  });

  it('hands an older Cypress its settings through env, the only way there is', () => {
    const older = plugin(
      {},
      { version: '12.0.0', env: { user: 'kept' }, isInteractive: true, isTextTerminal: true },
    );
    probaraNodeEvents(older.on, older.config);
    const first = plugin({}, { version: '15.10.0' });
    probaraNodeEvents(first.on, first.config);

    expect(older.config.env).toMatchObject({
      user: 'kept',
      probara: { version: VERSION, snap: true },
    });
    expect(older.config.expose).toEqual({});
    expect(first.config.env).toEqual({});
    expect(first.config.expose).toMatchObject({ probara: { version: VERSION } });
  });

  it('exposes the capture defaults of the run', () => {
    const snapDefaults = { hide: ['.clock'], fullPage: true };
    const events = plugin({ snapDefaults });
    probaraNodeEvents(events.on, events.config);

    expect(events.config.expose).toMatchObject({ probara: { snapDefaults } });
  });

  it('warns once, without the token, when the cases of the run cannot be read', async () => {
    const events = plugin({ runCasesOnly: true });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: SPEC });
    await events.emit('before:spec', { relative: SPEC });

    expect(log.lines.filter((line) => line.includes('runCasesOnly'))).toEqual([
      'warn: runCasesOnly needs the run whose tests to run: set run.ulid or PROBARA_RUN_ULID. Every test runs and is reported',
    ]);
    expect(log.lines.join('\n')).not.toContain(TOKEN);
  });

  it('accepts what the `probara.*` helpers of the browser send, and never fails a test with it', () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    const task = events.task('probara');
    const line = (over: Record<string, unknown>) => ({
      kind: 'line',
      line: { file: SPEC, test: 'Cart adds an item', ...over },
    });
    expect(
      task?.(line({ type: 'message', message: { type: 'title', value: 'Adds an item' } })),
    ).toBeNull();
    expect(
      task?.(line({ type: 'message', message: { type: 'parameters', value: { build: '42' } } })),
    ).toBeNull();
    expect(task?.('a string')).toBeNull();
    expect(task?.(42)).toBeNull();
    expect(task?.(undefined)).toBeNull();
    // Nothing of it throws into the browser, whatever the support file sends.
    expect(() =>
      task?.(line({ type: 'message', message: { type: 'title', value: 'x' } })),
    ).not.toThrow();

    // The reporter process reads them from the session; what it does with them is its own test.
    const lines = openLines(DIR).read() as unknown as { type: string }[];
    expect(lines.filter((line_) => line_.type === 'message')).toHaveLength(3);
  });

  it('writes the bytes of an attached file into the session, and records its copy', () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    const task = events.task('probara');

    expect(
      task?.({
        kind: 'attachment',
        line: {
          file: SPEC,
          test: 'Cart adds an item',
          type: 'attachment',
          name: 'note.txt',
          body: 'text',
        },
        text: 'hello',
      }),
    ).toBeNull();
    const bytes = task?.({
      kind: 'attachment',
      line: {
        file: SPEC,
        test: 'Cart adds an item',
        type: 'attachment',
        name: 'cart.csv',
        source: 'cart.csv',
        body: 'bytes',
      },
      base64: btoa('sku,qty\nA-1,2\n'),
    });

    expect(bytes).toBeNull();
    const lines = openLines(DIR).read() as unknown as {
      type: string;
      name: string;
      copy: string;
      body?: string;
      source?: string;
    }[];
    const attachments = lines.filter((line_) => line_.type === 'attachment');
    expect(attachments).toHaveLength(2);
    // Core's reader looks a copy up as `files/<uuid>`: a uuid of its own, never a path.
    for (const line_ of attachments) {
      expect(line_.copy).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    }
    expect(readFileSync(`${DIR}/files/${attachments[0]?.copy ?? ''}`, 'utf8')).toBe('hello');
    expect(readFileSync(`${DIR}/files/${attachments[1]?.copy ?? ''}`, 'utf8')).toBe(
      'sku,qty\nA-1,2\n',
    );
  });

  it('reads an attached path itself, from the project root, and warns once when it is missing', () => {
    removeSession(DIR);
    const root = mkdtempSync(join(tmpdir(), 'probara-attach-'));
    try {
      mkdirSync(join(root, 'fixtures'));
      writeFileSync(join(root, 'fixtures', 'cart.csv'), 'sku,qty\nA-1,2\n');
      const events = plugin({}, { projectRoot: root });
      probaraNodeEvents(events.on, events.config);
      const task = events.task('probara');
      const attach = (path: string) =>
        task?.({
          kind: 'attachment',
          line: {
            file: SPEC,
            test: 'Cart adds an item',
            type: 'attachment',
            name: 'cart.csv',
            source: 'cart.csv',
            body: 'bytes',
          },
          path,
        });

      expect(attach('fixtures/cart.csv')).toBeNull();
      expect(attach('fixtures/missing.csv')).toBeNull();
      expect(attach('fixtures/missing.csv')).toBeNull();

      const lines = openLines(DIR).read() as unknown as {
        type: string;
        copy: string;
      }[];
      const attachments = lines.filter((line_) => line_.type === 'attachment');
      // The missing file is left out: no line, so the reporter attaches nothing it cannot read.
      expect(attachments).toHaveLength(1);
      expect(readFileSync(`${DIR}/files/${attachments[0]?.copy ?? ''}`, 'utf8')).toBe(
        'sku,qty\nA-1,2\n',
      );
      expect(log.lines.filter((line_) => line_.includes('missing.csv'))).toEqual([
        'warn: probara.attach() could not read "fixtures/missing.csv" (ENOENT): it is not attached',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('answers the run selection with the cases of the run, and writes what it skipped', async () => {
    const runUlid = fake.seedRun({
      cases: [
        { caseDisplayId: 'SHOP-12', automationKey: 'cypress/e2e/cart.cy.js > Cart adds an item' },
      ],
    });
    const events = plugin({ runCasesOnly: true, run: { ulid: runUlid } });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: SPEC });
    const task = events.task('probara');
    // A task may answer with a promise (Cypress awaits it): the cases are read once, on the way.
    const asked = (titlePath: string[]) =>
      Promise.resolve(task?.({ kind: 'select', file: SPEC, titlePath })) as Promise<{
        selected: boolean;
      }>;

    // The run takes the case whose id its title names, and the one whose key it has.
    await expect(asked(['Cart', 'SHOP-12 adds an item'])).resolves.toEqual({ selected: true });
    await expect(asked(['Cart', 'adds an item'])).resolves.toEqual({ selected: true });
    await expect(asked(['Cart', 'pays by card'])).resolves.toEqual({ selected: false });

    // What it skipped, the reporter leaves out of the report when the spec ends.
    const written = JSON.parse(readFileSync(`${DIR}/selection.json`, 'utf8')) as Record<
      string,
      { run: string; deselected: string[][] }
    >;
    expect(written[SPEC]?.deselected).toEqual([['Cart', 'pays by card']]);
    expect(written[SPEC]?.run).toBe(runUlid);
  });

  it('answers the selection at once, never waiting for Probara: every test runs until the cases are read', () => {
    // A test that waits for an answer waits at most Cypress's `taskTimeout`, and core's retries take
    // longer than that: the answer never waits for Probara, it says what the plugin knows now.
    const runUlid = fake.seedRun({ cases: [] });
    const never = () => new Promise<Response>(() => undefined);
    const events = plugin({ runCasesOnly: true, run: { ulid: runUlid }, fetch: never });
    probaraNodeEvents(events.on, events.config);

    const answer = events.task('probara')?.({ kind: 'select', file: SPEC, titlePath: ['Cart'] });
    expect(answer).toEqual({ selected: true });
  });

  it('reads the cases of the run at before:run, which Cypress awaits without a task timeout', async () => {
    const runUlid = fake.seedRun({
      cases: [
        { caseDisplayId: 'SHOP-12', automationKey: 'cypress/e2e/cart.cy.js > Cart adds an item' },
      ],
    });
    const events = plugin({ runCasesOnly: true, run: { ulid: runUlid } });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });

    const task = events.task('probara');
    expect(task?.({ kind: 'select', file: SPEC, titlePath: ['Cart', 'pays by card'] })).toEqual({
      selected: false,
    });
    expect(fake.requestsTo('caseKeys')).toHaveLength(1);
  });

  it('knows the support file asked when every test it asked about is selected', async () => {
    const runUlid = fake.seedRun({
      cases: [
        { caseDisplayId: 'SHOP-12', automationKey: 'cypress/e2e/cart.cy.js > Cart adds an item' },
      ],
    });
    const events = plugin({ runCasesOnly: true, run: { ulid: runUlid } });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });
    await events.emit('before:spec', { relative: SPEC });
    events.task('probara')?.({ kind: 'select', file: SPEC, titlePath: ['Cart', 'adds an item'] });
    await events.emit('after:spec', { relative: SPEC }, { stats: { tests: 1, failures: 0 } });
    await events.emit('after:run', {});

    expect(log.lines.filter((line) => line.includes('needs the support file'))).toEqual([]);
  });

  it('takes every test when nothing selected it, and says what the support file is for', async () => {
    const runUlid = fake.seedRun({ cases: [] });
    const events = plugin({ runCasesOnly: true, run: { ulid: runUlid } });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: SPEC });
    await events.emit('after:spec', { relative: SPEC }, { stats: { tests: 0, failures: 0 } });
    await events.emit('after:run', {});

    // No spec ever asked: every test ran and is reported, and this says what would change it.
    expect(log.lines.filter((line) => line.includes('runCasesOnly'))).toEqual([
      "warn: runCasesOnly needs the support file: require('@probara/cypress-reporter/support') in the Cypress support file, or every test runs and is reported",
    ]);
  });

  it('answers no new test in cypress open, with the option off, or when Probara does not know any', async () => {
    const question = { kind: 'new-tests', file: SPEC, tests: [['Cart', 'adds']] };
    fake.setStability('SHOP', { repeatNewTests: { enabled: true } });
    for (const events of [
      plugin(),
      plugin({ repeatNewTests: false }),
      plugin({}, { isInteractive: true }),
    ]) {
      probaraNodeEvents(events.on, events.config);
      await events.emit('before:run', {});
      expect(events.task('probara')?.(question)).toBeNull();
    }
    expect(log.lines.filter((line) => line.startsWith('warn'))).toEqual([]);
  });

  it('answers the selection of a run it could not read, so every test runs', async () => {
    const events = plugin({ runCasesOnly: true, run: { ulid: 'not a ulid' } });
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: SPEC });

    await expect(
      Promise.resolve(
        events.task('probara')?.({ kind: 'select', file: SPEC, titlePath: ['Cart'] }),
      ),
    ).resolves.toEqual({ selected: true });
  });

  it('says nothing when the reporter process handed over no result at all', async () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:spec', { relative: SPEC });
    await events.emit(
      'after:spec',
      { relative: SPEC },
      { stats: { tests: 0, failures: 0 }, video: null },
    );
    await events.emit('after:run', { totalDuration: 1 });

    // No run is created and nothing is logged, and the plugin never claims a reporter is missing.
    // A run of a config that registers no reporter therefore reports nothing and says nothing about
    // it: what the user sees is a run that never got results, and the reporter process' own warning
    // is the only one that names it (`SETUP_MISSING`, once per spec).
    expect(log.lines.filter((line) => !line.startsWith('debug:'))).toEqual([]);
    expect(fake.runs()).toEqual([]);
  });
});

describe('the test context', () => {
  const ask = (events: FakePlugin, titlePath: string[]) =>
    Promise.resolve(events.task('probara')?.({ kind: 'test-context', file: SPEC, titlePath }));

  it('opens the run at the first test, answers its ULID and each key, and reports into it', async () => {
    const events = plugin();
    probaraNodeEvents(events.on, events.config);
    await events.emit('before:run', { browser: { name: 'electron' } });
    await events.emit('before:spec', { relative: SPEC });

    const first = (await ask(events, ['Cart', 'SHOP-12 adds an item'])) as { runUlid: string };
    const [created] = fake.runs();
    expect(first).toEqual({
      runUlid: created?.ulid,
      automationKey: `${SPEC} > Cart adds an item`,
    });
    await expect(ask(events, ['Cart', 'pays'])).resolves.toEqual({
      runUlid: created?.ulid,
      automationKey: `${SPEC} > Cart pays`,
    });
    expect(fake.requestsTo('createRun')).toHaveLength(1);

    handedOver(SPEC, [resultOf('Cart adds an item', 'passed')]);
    await events.emit(
      'after:spec',
      { relative: SPEC },
      { stats: { tests: 1, failures: 0 }, video: null },
    );
    await events.emit('after:run', { totalDuration: 1 });
    expect(fake.runs().map((run) => [run.ulid, run.state])).toEqual([[first.runUlid, 'closed']]);
    expect(entriesOf(fake)).toEqual({ [`${SPEC} > Cart adds an item | -`]: ['passed'] });
  });

  it('answers the run the options reuse, without creating one', async () => {
    const runUlid = fake.seedRun({ cases: [] });
    const events = plugin({ run: { ulid: runUlid } });
    probaraNodeEvents(events.on, events.config);
    await expect(ask(events, ['Cart', 'pays'])).resolves.toEqual({
      runUlid,
      automationKey: `${SPEC} > Cart pays`,
    });
    expect(fake.requestsTo('createRun')).toHaveLength(0);
  });

  it('answers null when nothing is reported, and in cypress open', async () => {
    removeSession(DIR);
    const off = plugin({ env: { PROBARA_PROJECT: 'SHOP', PROBARA_BASE_URL: fake.baseUrl } });
    probaraNodeEvents(off.on, off.config);
    await expect(ask(off, ['Cart', 'pays'])).resolves.toBeNull();

    resetRun();
    const open = plugin({}, { isInteractive: true });
    probaraNodeEvents(open.on, open.config);
    await expect(ask(open, ['Cart', 'pays'])).resolves.toBeNull();
    expect(fake.requestsTo('createRun')).toHaveLength(0);
  });
});
