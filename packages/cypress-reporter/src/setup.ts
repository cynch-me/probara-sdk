/**
 * `@probara/cypress-reporter/setup`: the `setupNodeEvents` of the Cypress config. It turns on what
 * only the plugin can do: it owns the Probara run (created, completed and closed where Cypress
 * awaits `after:run`), reads the results the reporter process handed over, attaches the video of
 * each spec to its failed results, registers the `probara` task the `probara.*` helpers of the
 * support file call, and tells the browser what it needs through `config.expose`.
 *
 * Cypress runs this in a **child** process of the one that builds the reporter, so nothing here is
 * module state with the reporter: the two meet in the session directory (`session-files.ts`).
 *
 * Without it the reporter still sends every result, one run per spec, and one warning names what
 * is missing.
 */
import {
  createNewTestRepeater,
  listRunCaseKeys,
  loadRepeatPlan,
  redact,
  runUlidOf,
  type Logger,
  type RepeatPlan,
  type RunSelection,
} from '@probara/core';
import type { ProbaraExpose } from './plugin-message.js';
import { payloadOf, type RepeatsAnswer } from './browser-message.js';
import { cypressTestIdentity, automationKeyOf } from './identity.js';
import type {
  CypressBeforeRun,
  CypressPluginConfig,
  CypressPluginEvents,
  CypressRunResults,
  CypressScreenshotDetails,
  CypressSpecResults,
} from './cypress.js';
import { resolveSetup, type ProbaraCypressOptions, type Setup } from './options.js';
import { probaraOptionsOf } from './reporter-options.js';
import {
  addAttachment,
  addDeselected,
  addLine,
  addScreenshot,
  beginSpec,
  closeRun,
  completeRun,
  endSpec,
  leaveFailure,
  openRun,
  runFailure,
  setBrowser,
  setParallel,
  testContextRun,
  testContextSettled,
} from './run.js';
import { VERSION } from './version.js';

/**
 * The types a typed `setupNodeEvents` needs: the `on` it registers on, and the config it is handed
 * (and hands back), with the part of it this package reads.
 */
export type {
  CypressBeforeRun,
  CypressPluginConfig,
  CypressPluginEvents,
  CypressPluginHandler,
  CypressRunResults,
  CypressScreenshotDetails,
  CypressSpecResults,
  CypressSpecStats,
} from './cypress.js';
export type { Setup, ProbaraCypressOptions } from './options.js';

/** The warning of `runCasesOnly` without a run to take the tests from. */
const SELECTION_RUN_MISSING =
  'runCasesOnly needs the run whose tests to run: set run.ulid or PROBARA_RUN_ULID. Every test runs and is reported';

/** What each reason the run's cases could not be read says. */
function selectionFailed(run: string, reason: string): string {
  return `runCasesOnly: could not read the cases of the run ${run} (${reason}). Every test runs and is reported`;
}

/** The warning of `runCasesOnly` when nothing ever asked about the selection. */
const SELECTION_NO_SUPPORT =
  "runCasesOnly needs the support file: require('@probara/cypress-reporter/support') in the Cypress support file, or every test runs and is reported";

/** The warning of a run that repeats new tests when no spec asked which ones are. */
const REPEATS_NO_SUPPORT =
  "Repeating new tests needs the support file: require('@probara/cypress-reporter/support') in the Cypress support file. Every new test ran once";

/**
 * Answers which tests of a spec are new. The tests of a run are known spec by spec, so whether too
 * many look new is judged on those of the specs so far, each counted once however often it asks.
 */
function newTestsOf(plan: RepeatPlan, setup: Setup) {
  const rootDir = setup.core.rootDir ?? process.cwd();
  const repeater = createNewTestRepeater(plan, { rootDir });
  const { projectCodes, keyIncludesFile } = setup;
  const specs = new Map<string, { tests: number; fresh: number }>();
  return (file: string, tests: readonly (readonly string[])[]): RepeatsAnswer | null => {
    const isNew = tests.map((titlePath) => {
      const test = { suiteTitles: [], title: titlePath.join(' ').trim() };
      const { identity, ids } = cypressTestIdentity(file, test, {
        projectCodes,
        keyIncludesFile,
        rootDir,
      });
      return repeater.isNew({ identity, caseDisplayIds: ids });
    });
    specs.set(file, { tests: tests.length, fresh: isNew.filter(Boolean).length });
    const counts = [...specs.values()];
    const all = counts.reduce((sum, spec) => sum + spec.tests, 0);
    const fresh = counts.reduce((sum, spec) => sum + spec.fresh, 0);
    if (!isNew.includes(true) || repeater.tooManyNew(fresh, all)) return null;
    // Without the keys, which can be thousands: only what a test says of itself is judged there.
    const { projectId, createsCases, knownCases } = plan;
    const { failOnFlaky, steps, faultyMinTests, faultyPercent } = plan;
    return {
      isNew,
      plan: {
        projectId,
        createsCases,
        knownCases,
        failOnFlaky,
        steps,
        faultyMinTests,
        faultyPercent,
      },
    };
  };
}

/** What the `cy.task('probara', …)` of the browser answers to a `select`. */
export interface SelectionAnswer {
  selected: boolean;
}

/**
 * Whether the test of the spec at `file` whose titles are `titlePath` belongs to the run of
 * `selection`: its automation key is one of the run's cases, or its title or a describe names one
 * of them. Decided here, with the reporter's own identity (`identity.ts`), so the browser and the
 * report agree on one implementation; a `probara.id()` counts for nothing (it runs with the test,
 * after this question).
 */
export function selects(
  selection: RunSelection,
  file: string,
  titlePath: readonly string[],
): boolean {
  // The browser sends the describes and the title; the identity of the reporter is one full title,
  // which is what cypress-junit writes as the `name` of a testcase.
  const test = { suiteTitles: [], title: titlePath.join(' ').trim() };
  const context = {
    projectCodes: selection.projectCodes,
    keyIncludesFile: selection.keyIncludesFile,
    rootDir: selection.rootDir,
  };
  if (cypressTestIdentity(file, test, context).ids.some((id) => selection.caseIds.includes(id)))
    return true;
  const key = automationKeyOf(file, test, context);
  return key !== undefined && selection.keys.includes(key);
}

/**
 * Registers the Node events of a Cypress run. Use it as the whole of `setupNodeEvents`:
 * `setupNodeEvents(on, config) { return probaraNodeEvents(on, config); }`. Returns `config`, with
 * `config.expose.probara` added when anything is reported (so the `probara.*` helpers of the
 * support file stay quiet when it is not). Never throws.
 */
export function probaraNodeEvents(
  on: CypressPluginEvents,
  config: CypressPluginConfig,
): CypressPluginConfig {
  try {
    // The plugin knows what the reporter alone cannot: the project root, and whether the run is
    // interactive. It resolves the options of the run once, for its own work and the reporter's.
    // `config.reporterOptions` is whatever the user wrote; core turns reporting off for what it
    // cannot read, and the reporter resolves the same options in its own process, read the same way
    // (`reporter-options.ts`): a multi-reporter's wrapper is unwrapped by both, or the plugin would
    // own a run it resolved no settings for while the reporter sent everything into it.
    const given = probaraOptionsOf(config.reporterOptions ?? {}) as ProbaraCypressOptions;
    const setup = resolveSetup(given, config.projectRoot, config.version);
    const { logger } = setup.core;
    for (const warning of setup.warnings) logger?.warn(warning);
    const interactive = config.isInteractive === true && config.isTextTerminal !== true;
    const reports = openRun(setup, interactive) !== undefined;
    let spec = '';
    /**
     * The cases of the run, read once, from the moment the plugin loads: `before:run` waits for
     * them (Cypress awaits it, with no task timeout), so every test of a `cypress run` is asked
     * about with the cases known.
     */
    const cases = readOnce(setup, logger);
    /** What the cases resolved to; `undefined` until they are read, or when they could not be. */
    let chosen: RunSelection | undefined;
    void cases.then((read) => {
      chosen = read;
    });
    /** Whether the support file asked about the selection at all, in any spec of the run. */
    let asked = false;
    /** How to repeat the new tests, read once like the cases; `undefined` when nothing repeats. */
    let plan: RepeatPlan | undefined;
    let newTests: ReturnType<typeof newTestsOf> | undefined;
    let askedForNewTests = false;
    const repeats = (
      reports && !interactive ? loadRepeatPlan(setup.core) : Promise.resolve(undefined)
    ).then((read) => {
      plan = read;
      newTests = read === undefined ? undefined : newTestsOf(read, setup);
    });
    /**
     * The answer to `select`: whether the cases of the run take the test that asked. Answered from
     * what the plugin knows, never by waiting for Probara: a test waits for a task at most
     * Cypress's `taskTimeout`, and core's retries take longer. Without the cases (not read yet, or
     * unreadable) every test is in the run.
     */
    const selectTest = ({ file, titlePath }: { file: string; titlePath: string[] }) => {
      asked = true;
      if (chosen === undefined) return { selected: true } satisfies SelectionAnswer;
      const selected = selects(chosen, file, titlePath);
      if (!selected) addDeselected(file, chosen.run, titlePath);
      return { selected } satisfies SelectionAnswer;
    };

    on('before:run', async (details: CypressBeforeRun) => {
      setBrowser(details.browser?.name);
      setParallel(details.parallel === true);
      await Promise.all([cases, repeats]);
    });

    on('before:spec', async (given_: { relative: string }) => {
      spec = given_.relative;
      beginSpec(spec);
      // Read once, however many specs the run has: `before:run` read them already.
      await cases;
    });

    on('after:screenshot', (details: CypressScreenshotDetails) => {
      addScreenshot(spec, details);
    });

    // `cypress open` passes no results (it fires this only with `experimentalInteractiveRunEvents`).
    on(
      'after:spec',
      async (given_: { relative: string }, results: CypressSpecResults | undefined) => {
        await testContextSettled();
        endSpec(given_.relative, videoOf(results), results?.stats, plan?.failOnFlaky);
      },
    );

    // Awaited by Cypress before it ends the run: everything the reporter handed over is sent, and
    // the run this created is closed, whatever the exit code of the tests was. A plugin that owns
    // no run (`openRun` opens none when the run takes no result) has nothing to send here.
    on('after:run', async (results?: CypressRunResults) => {
      // The support file asked about the selection in no spec of the run: every test ran and is
      // reported, and this says what would have made the selection work.
      if (chosen !== undefined && !asked) logger?.warn(SELECTION_NO_SUPPORT);
      if (plan !== undefined && !askedForNewTests) logger?.warn(REPEATS_NO_SUPPORT);
      // The run hands its own lines over before this answers: Cypress ends the plugin process (and
      // the pipe its output goes through) the moment it does.
      await completeRun(results);
      const failure = runFailure();
      if (failure !== undefined && (await leaveFailure(failure, config.version))) return;
      closeRun();
      // Cypress fails the run of a plugin that rejects, which only `snapFailOnUploadFailure` asks for.
      if (failure !== undefined) throw new Error(failure);
    });

    on('task', {
      probara(payload: unknown) {
        const message = payloadOf(payload);
        if (message === undefined) return null;
        if (message.kind === 'line') {
          addLine(message.line);
          return null;
        }
        if (message.kind === 'attachment') {
          addAttachment(message, config.projectRoot);
          return null;
        }
        if (message.kind === 'test-context') return answerTestContext(setup, message);
        if (message.kind === 'new-tests') {
          askedForNewTests = true;
          return newTests?.(message.file, message.tests) ?? null;
        }
        // The run selection: the plugin decides, with the identity the reporter itself uses.
        return selectTest(message);
      },
    });

    expose(config, setup, interactive);
    return config;
  } catch {
    // The plugin must never break the run: the reporter reports on its own, and says why.
    return config;
  }
}

/** How long a test waits for the run of the test context, well within Cypress's `taskTimeout`. */
const TEST_CONTEXT_WAIT_MS = 10_000;

/** What the browser sets on the page and sends with each request while the test runs. */
export interface TestContextAnswer {
  runUlid: string;
  automationKey: string;
}

/**
 * The answer to `test-context`: the run the results go into, and the key the reporter sends the
 * test with (its own identity, as for the run selection), or `null` without a run, or when it is
 * not open within {@link TEST_CONTEXT_WAIT_MS} (the next test asks again).
 */
async function answerTestContext(
  setup: Setup,
  { file, titlePath }: { file: string; titlePath: string[] },
): Promise<TestContextAnswer | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
    }, TEST_CONTEXT_WAIT_MS);
  });
  const runUlid = await Promise.race([testContextRun(), timeout]);
  clearTimeout(timer);
  if (runUlid === undefined) return null;
  const automationKey = automationKeyOf(
    file,
    { suiteTitles: [], title: titlePath.join(' ').trim() },
    {
      projectCodes: setup.projectCodes,
      keyIncludesFile: setup.keyIncludesFile,
      rootDir: setup.core.rootDir ?? process.cwd(),
    },
  );
  return automationKey === undefined ? null : { runUlid, automationKey };
}

/** The video of a spec, or `null` when it has none. */
function videoOf(results: CypressSpecResults | undefined): string | null {
  return typeof results?.video === 'string' && results.video !== '' ? results.video : null;
}

/**
 * The cases of the run, read once however many specs (or `select` messages) ask for them, and
 * `undefined` without one to ask: every test then runs and is reported.
 */
function readOnce(setup: Setup, logger: Logger | undefined): Promise<RunSelection | undefined> {
  return setup.runCasesOnly ? readSelection(setup, logger) : Promise.resolve(undefined);
}

/** Whether a Cypress has `config.expose`: 15.10 and later. Before it, `config.env` is what reaches the browser. */
function exposes(version = ''): boolean {
  const [major = Infinity, minor = 0] = version.split('.').map(Number);
  return version === '' || major > 15 || (major === 15 && minor >= 10);
}

/**
 * What the browser side of this run needs (`Cypress.expose('probara')`): the version of the
 * package, whether to capture the console, and whether to ask about the run's cases before each
 * test. Left out entirely when nothing is reported, so the helpers stay quiet.
 *
 * Everything it holds has to be known when `setupNodeEvents` returns: Cypress sends the browser
 * what `config.expose` holds at that moment, and what the plugin fills in later (at `before:spec`,
 * where it reads the cases of the run) never reaches a spec (verified in a real Cypress 16.1.1
 * run). The cases themselves are therefore asked for, per test, with a `select` message.
 */
function expose(config: CypressPluginConfig, setup: Setup, interactive: boolean): void {
  const channel = exposes(config.version) ? 'expose' : 'env';
  const given = (config[channel] ??= {});
  given.probara = {
    version: VERSION,
    captureOutput: setup.captureOutput,
    runCasesOnly: setup.runCasesOnly,
    snap: !interactive,
    ...(setup.snapDefaults === undefined ? {} : { snapDefaults: setup.snapDefaults }),
    repeatNewTests: !interactive && setup.core.repeatNewTests !== false,
  } satisfies ProbaraExpose;
}

/**
 * The cases of the run `runCasesOnly` takes the tests from, read once by the plugin, or `undefined`
 * after one warning when they cannot be read: every test then runs and is reported. Never rejects.
 */
async function readSelection(
  setup: Setup,
  logger: Logger | undefined,
): Promise<RunSelection | undefined> {
  const { run, env } = setup.core;
  const ulid = runUlidOf(run, env ?? process.env);
  if (ulid === '') {
    logger?.warn(SELECTION_RUN_MISSING);
    return undefined;
  }
  try {
    const summary = await listRunCaseKeys({ ...setup.core, run: { ulid } });
    if (summary.status !== 'listed') {
      logger?.warn(selectionFailed(ulid, summary.error?.message ?? 'reporting to Probara is off'));
      return undefined;
    }
    return {
      run: ulid,
      keys: summary.cases.flatMap(({ automationKey }) =>
        automationKey === null ? [] : [automationKey],
      ),
      caseIds: summary.cases.map(({ caseDisplayId }) => caseDisplayId),
      projectCodes: setup.projectCodes,
      keyIncludesFile: setup.keyIncludesFile,
      rootDir: setup.core.rootDir ?? process.cwd(),
    };
  } catch (error) {
    // Only a guard: core refuses a malformed run.ulid, and listRunCaseKeys never rejects.
    const { apiToken, githubToken, env = process.env } = setup.core;
    const secrets = [
      apiToken,
      githubToken,
      env.PROBARA_API_TOKEN,
      env.PROBARA_GITHUB_TOKEN,
      env.GITHUB_TOKEN,
    ].filter((secret): secret is string => typeof secret === 'string' && secret !== '');
    logger?.warn(
      selectionFailed(
        ulid,
        redact(error instanceof Error ? error.message : String(error), secrets),
      ),
    );
    return undefined;
  }
}
