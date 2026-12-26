/** The Playwright reporter: translates Playwright's events into `@probara/core` results. */
import type {
  FullConfig,
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from '@playwright/test/reporter';
import { resolve } from 'node:path';
import {
  createAdapterSession,
  createReporter,
  keepLastTaken,
  logAdapterError,
  openRunEarly,
  resolveConfig,
  resolveSnapSubset,
  warnUnsentSnapSubset,
  uploadSnapScreenshots,
  type AdapterSession,
  type Logger,
  type ProbaraReporter,
  type ReporterOptions,
  type SnapScreenshotInput,
  type TestResultInput,
} from '@probara/core';
import { resolveSetup, type ProbaraPlaywrightOptions, type Setup } from './options.js';
import { snapsOfAttempt } from './snap-attempt.js';
import { textRenderingWarning } from './snap-text-rendering.js';
import { testSelectionOf } from './test-selection.js';
import {
  createTestContextFile,
  removeTestContextFile,
  TEST_CONTEXT_FILE_ENV,
  testContextRequested,
  writeTestContextRun,
} from './test-context-run.js';
import { toAttempt, type TranslationContext } from './translate.js';
import { VERSION } from './version.js';

const SNAP_OPTION_MISSING =
  'This sharded run sends Probara Snap screenshots without the snap option: set snap: true (PROBARA_SNAP=true) in every shard, or the build will not complete when a shard takes no screenshot';

const SEND_WITHOUT_SCREENSHOTS = 'set snap: true (PROBARA_SNAP=true)';

/**
 * `config.shard` as Probara Snap counts it, the index from 0: none for a run without shards, a
 * merge of blob reports, or a Playwright that does not say.
 */
function snapShardOf(config: {
  shard?: FullConfig['shard'];
}): { index: number; total: number } | undefined {
  const { shard } = config;
  return shard === null || shard === undefined
    ? undefined
    : { index: shard.current - 1, total: shard.total };
}

const SNAP_DEFAULTS_ENV = 'PROBARA_SNAP_DEFAULTS';
const SNAP_SDK = { name: '@probara/playwright-reporter', version: VERSION };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The title of `test` for a log line, or a placeholder when even that fails. */
function titleOf(test: TestCase): string {
  try {
    return `"${test.title}"`;
  } catch {
    return 'a test';
  }
}

/**
 * Sends every test result of a Playwright run to Probara. Register it in `playwright.config`:
 * `reporter: [['list'], ['@probara/playwright-reporter']]`. It never throws into Playwright and
 * changes Playwright's exit code only with `snapFailOnUploadFailure`: reporting failures are logged on stderr.
 */
export default class ProbaraPlaywrightReporter implements Reporter {
  private readonly options: ProbaraPlaywrightOptions;
  private probara: ProbaraReporter | undefined;
  private context: TranslationContext = { projectCodes: [], captureOutput: false };
  private logger: Logger | undefined;
  /** What was handed to core, for the `Sending N results` line, and the warnings given once. */
  private session: AdapterSession = createAdapterSession();
  /** Core's options once the run began: the connection the Snap upload shares with the reports. */
  private core: ReporterOptions | undefined;
  /** The Snap options that were set, the build name aside. */
  private snapBuild: Setup['snapUpload'] = {};
  /** The names of the Snap builds, and the one of each test when it depends on it. */
  private snapBuildNames: readonly string[] = [];
  private snapBuildNameOf: Setup['snapBuildNameOf'];
  /** What to say of the browsers of the run, once it took a screenshot. */
  private textRendering: string | undefined;
  /** The `snap` option: a shard of a sharded run is sent even without screenshots. */
  private snap = false;
  /** The job has no API token and signs in to Snap alone. */
  private snapOnly = false;
  /** Whether the screenshots Playwright takes by itself go to Snap too. */
  private snapScreenshots = false;
  private snapDefaults: Setup['snapDefaults'];
  private snapFailure: Setup['snapFailure'] = () => undefined;
  /** The Playwright of the run, as the automation library of each screenshot. */
  private automationLibrary: SnapScreenshotInput['automationLibrary'];
  /** `config.shard` as Probara Snap counts it: the index from 0. */
  private shard: { index: number; total: number } | undefined;
  /** The Snap screenshots of each test, each of the last attempt that took it, in the order they ended, with their build. */
  private readonly snaps = new Map<
    string,
    { buildName?: string; captures: SnapScreenshotInput[] }
  >();
  /** The screenshots of the failures, of every attempt. */
  private readonly snapFailures: { buildName?: string; captures: SnapScreenshotInput[] }[] = [];
  private takeDefaultsBack: () => void = () => undefined;
  /** The run of the test context being opened: results wait for it, in the order they ended. */
  private opening: Promise<void> | undefined;
  private readonly waiting: [TestCase, TestResult][] = [];
  /** The file the run of the test context is handed to the workers in. */
  private testContextFile: string | undefined;

  constructor(options: ProbaraPlaywrightOptions = {}) {
    this.options = options;
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: FullConfig): void {
    try {
      const options: unknown = this.options;
      if (typeof options !== 'object' || options === null) {
        // Core turns reporting off with a problem for options that are not an object.
        this.probara = createReporter(options as ReporterOptions);
        return;
      }
      const setup = resolveSetup(this.options, config.rootDir);
      this.context = { projectCodes: setup.projectCodes, captureOutput: setup.captureOutput };
      this.logger = setup.core.logger;
      this.core = setup.core;
      this.snapBuild = setup.snapUpload;
      this.snapBuildNames = setup.snapBuildNames;
      this.snapBuildNameOf = setup.snapBuildNameOf;
      this.textRendering = textRenderingWarning(config.projects);
      this.snap = setup.snap;
      this.snapOnly = setup.snapOnly;
      this.snapScreenshots = setup.snapScreenshots;
      this.snapDefaults = setup.snapDefaults;
      this.snapFailure = setup.snapFailure;
      this.handDefaults(setup);
      this.shard = snapShardOf(config);
      this.automationLibrary =
        typeof config.version === 'string' && config.version !== ''
          ? { name: '@playwright/test', version: config.version }
          : undefined;
      this.session = createAdapterSession({
        logger: setup.core.logger,
        statusRules: setup.statusRules,
        projectCodes: setup.projectCodes,
      });
      if (testContextRequested() && resolveConfig(setup.core, setup.core.env ?? process.env).ok) {
        this.openTestContextRun(setup);
      } else {
        this.probara = createReporter(setup.core);
      }
    } catch (error) {
      // A reporter must never break the test run: nothing is reported, and the log says why.
      this.probara = undefined;
      this.logError(`Probara reporting is off: the reporter could not start: ${messageOf(error)}`);
    }
  }

  /** Called once per attempt: every retry is a result of its own, in attempt order. */
  onTestEnd(test: TestCase, result: TestResult): void {
    if (this.opening !== undefined) {
      this.waiting.push([test, result]);
      return;
    }
    this.reportAttempt(test, result);
  }

  private reportAttempt(test: TestCase, result: TestResult): void {
    try {
      // Sent, or written to the results file while reporting is off.
      if (this.probara?.acceptsResults !== true) return;
      const attempt = toAttempt(test, result, this.context);
      for (const problem of attempt.problems) this.session.warnOnce(problem, titleOf(test));
      if (attempt.ignored) {
        this.session.countIgnored();
        return;
      }
      // Counted as core sends it: mapped by statusMapping, then left out by statusFilter.
      this.session.count(attempt.input, test);
      this.probara.addResult(attempt.input);
      this.collectSnaps(test, result, attempt.input);
    } catch (error) {
      // A reporter must never break the test run: this attempt is lost, and the log says why.
      this.logError(`Could not report an attempt of ${titleOf(test)}: ${messageOf(error)}`);
    }
  }

  async onEnd(result?: FullResult): Promise<{ status: 'failed' } | undefined> {
    try {
      await this.opening;
      this.closeTestContext();
      this.takeDefaultsBack();
      this.logResults();
      const summary = await this.probara?.complete();
      const [failure] = await this.uploadSnaps(summary?.run?.ulid, result);
      if (failure === undefined) return undefined;
      this.logError(failure);
      // external: `playwright merge-reports` ends with exit 0 whatever status a reporter answers.
      if (process.argv.includes('merge-reports')) {
        process.once('exit', () => {
          process.exitCode ||= 1;
        });
      }
      return { status: 'failed' };
    } catch (error) {
      // `complete()` never rejects; this only guards the reporter's own code.
      this.logError(`Could not finish reporting: ${messageOf(error)}`);
      return undefined;
    }
  }

  /**
   * Opens the run before the tests start, for the test context: a file in
   * `PROBARA_TEST_CONTEXT_FILE`, set now so the workers Playwright forks next inherit it, receives
   * the run once it is open (or nothing when it cannot be), and the results report into it. Results
   * that end meanwhile wait, in order.
   */
  private openTestContextRun(setup: ReturnType<typeof resolveSetup>): void {
    const file = createTestContextFile();
    this.testContextFile = file;
    process.env[TEST_CONTEXT_FILE_ENV] = file;
    const rootDir = resolve(setup.core.rootDir ?? process.cwd());
    this.opening = openRunEarly(setup.core)
      .then(({ options, runUlid }) => {
        writeTestContextRun(
          file,
          runUlid === undefined
            ? undefined
            : { runUlid, rootDir, projectCodes: [...setup.projectCodes] },
        );
        this.probara = createReporter(options);
      })
      .catch((error: unknown) => {
        this.logError(
          `Probara reporting is off: the reporter could not start: ${messageOf(error)}`,
        );
      })
      .finally(() => {
        this.opening = undefined;
        for (const [test, result] of this.waiting.splice(0)) this.reportAttempt(test, result);
      });
  }

  /** The workers Playwright forks next inherit the capture defaults in their variable. */
  private handDefaults({ snapDefaults }: Setup): void {
    if (snapDefaults === undefined) return;
    const before = process.env[SNAP_DEFAULTS_ENV];
    process.env[SNAP_DEFAULTS_ENV] = JSON.stringify(snapDefaults);
    this.takeDefaultsBack = () => {
      if (before === undefined) Reflect.deleteProperty(process.env, SNAP_DEFAULTS_ENV);
      else process.env[SNAP_DEFAULTS_ENV] = before;
    };
  }

  /** The workers are done: the file of the test context goes. */
  private closeTestContext(): void {
    const file = this.testContextFile;
    if (file === undefined) return;
    this.testContextFile = undefined;
    if (process.env[TEST_CONTEXT_FILE_ENV] === file)
      Reflect.deleteProperty(process.env, TEST_CONTEXT_FILE_ENV);
    try {
      removeTestContextFile(file);
    } catch {
      // A file left in the temp directory never breaks the run.
    }
  }

  /**
   * Keeps the Snap screenshots of this attempt as those of its test, with the ones only an earlier attempt took. Nothing
   * is kept while reporting is off.
   */
  private collectSnaps(test: TestCase, result: TestResult, input: TestResultInput): void {
    if (this.probara?.enabled !== true && !this.snapOnly) return;
    const { captures, failures } = snapsOfAttempt(test, result, input, {
      rootDir: this.core?.rootDir,
      automationLibrary: this.automationLibrary,
      project: test.parent.project()?.name,
      automatic: this.snapScreenshots,
    });
    const key = (test as { id?: string }).id ?? JSON.stringify(test.titlePath());
    if (captures.length === 0 && failures.length === 0) return;
    const buildName = this.snapBuildNameOf?.(test) ?? this.snapBuildNames[0];
    const build = buildName === undefined ? {} : { buildName };
    if (captures.length > 0) {
      const earlier = this.snaps.get(key)?.captures ?? [];
      this.snaps.delete(key);
      this.snaps.set(key, { ...build, captures: keepLastTaken(earlier, captures) });
    }
    if (failures.length > 0) this.snapFailures.push({ ...build, captures: failures });
  }

  /**
   * Sends the screenshots as one shard of each Snap build; core logs the build or the failure. With
   * the `snap` option, a shard of a sharded run is sent without screenshots too: its build waits
   * for every shard, and so are a job that joins a build by a nonce that was set and a subset.
   * Without it, a run that took none sends nothing, and warns when it ran a part of the visual tests. A skipped run always sends its build, and one that
   * saves its screenshots always writes its list. Answers why the run must fail, if it must.
   */
  private async uploadSnaps(
    runUlid: string | undefined,
    result: FullResult | undefined,
  ): Promise<string[]> {
    const { core } = this;
    if (core === undefined) return [];
    const builds = new Map<string | undefined, SnapScreenshotInput[]>(
      (this.snapBuildNames.length === 0 ? [undefined] : this.snapBuildNames).map((name) => [
        name,
        [],
      ]),
    );
    // A run that takes no part in Snap makes no build of its failures.
    const failures =
      this.snap || this.snapScreenshots || this.snaps.size > 0 ? this.snapFailures : [];
    const reasons: (string | undefined)[] = [];
    const unlisted = new Set<string>();
    for (const { buildName, captures } of [...this.snaps.values(), ...failures]) {
      const build = builds.get(buildName);
      if (build === undefined) unlisted.add(String(buildName));
      else build.push(...captures);
    }
    for (const name of unlisted) {
      const message = `Could not send the Snap screenshots of the build "${name}": the values of snapBuildName do not list it`;
      this.logError(message);
      reasons.push(this.snapFailure({ status: 'failed', error: { message } }, true));
    }
    const sharded = this.shard !== undefined && this.shard.total > 1;
    const joins = sharded || (this.shard === undefined && this.snapBuild.nonce !== undefined);
    const skipped = this.snapBuild.skipped === true;
    const takesPart = this.snaps.size > 0 || failures.length > 0 || this.snap;
    const subset = takesPart
      ? resolveSnapSubset(this.snapBuild.subset, testSelectionOf(process.argv), this.logger)
      : undefined;
    const { output, allowEmpty } = this.snapBuild;
    const alone =
      skipped ||
      output !== undefined ||
      (this.snap && (joins || subset === true || allowEmpty === true));
    const refused = this.snapFailure(undefined, takesPart || skipped || output !== undefined);
    if (refused !== undefined) return [refused];
    if (this.snaps.size > 0 && !skipped) {
      if (sharded && !this.snap) this.logger?.warn(SNAP_OPTION_MISSING);
      if (this.textRendering !== undefined) this.logger?.warn(this.textRendering);
    }
    const unsent = alone
      ? []
      : [...builds].flatMap(([name, screenshots]) => (screenshots.length === 0 ? [name] : []));
    if (unsent.length > 0 && !this.snap) {
      const { snapBuild, snapDefaults, snapScreenshots } = this;
      warnUnsentSnapSubset(
        {
          ...snapBuild,
          defaults: snapDefaults,
          ...(takesPart || snapScreenshots || this.snapBuildNames.length > 0 ? { snap: true } : {}),
        },
        testSelectionOf(process.argv),
        {
          remedy: SEND_WITHOUT_SCREENSHOTS,
          buildNames: unsent.filter((name) => name !== undefined),
        },
        this.logger,
      );
    }
    for (const [buildName, screenshots] of builds) {
      if (screenshots.length === 0 && !alone) continue;
      const summary = await uploadSnapScreenshots({
        ...core,
        ...this.snapBuild,
        outputBuildNames: [...builds.keys()],
        subset,
        ...(result === undefined
          ? {}
          : {
              testReport: {
                status: result.status,
                startedAt: result.startTime.getTime(),
                durationMs: result.duration,
              },
            }),
        ...(buildName === undefined ? {} : { buildName }),
        sdk: SNAP_SDK,
        screenshots,
        ...(this.shard === undefined ? {} : { shard: this.shard }),
        ...(runUlid === undefined ? {} : { runUlid }),
      });
      reasons.push(this.snapFailure(summary, true));
    }
    return reasons.filter((reason) => reason !== undefined);
  }

  /** One error line on stderr, without the token, even before the logger is known. */
  private logError(message: string): void {
    logAdapterError(message, this.options, this.logger);
  }

  /**
   * `Sending 3 results of 2 tests (1 passed, 1 failed, 1 skipped, 0 blocked)`, with the statuses
   * core sends (after `statusMapping`), and the attempts `statusFilter` leaves out, before core
   * logs the run.
   */
  private logResults(): void {
    // Core logs the results file it writes instead.
    if (this.probara?.enabled !== true) return;
    const line = this.session.summaryLine();
    if (line !== undefined) this.logger?.info(line);
  }
}
