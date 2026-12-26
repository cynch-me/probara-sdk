/** The Playwright reporter: translates Playwright's events into `@probara/core` results. */
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
  TestRun,
} from '@playwright/test/reporter';
import { resolve } from 'node:path';
import {
  buildAutomationKey,
  createAdapterSession,
  createRepeatRules,
  createReporter,
  loadRepeatPlan,
  logAdapterError,
  openRunEarly,
  resolveConfig,
  uploadSnapScreenshots,
  type AdapterSession,
  type Logger,
  type ProbaraReporter,
  type ReporterOptions,
  type SnapScreenshotInput,
  type TestResultInput,
} from '@probara/core';
import { repeatNewTestsRequest, resolveSetup, type ProbaraPlaywrightOptions } from './options.js';
import { CASE_ANNOTATION, NO_REPEAT_ANNOTATION, readMetadata } from './metadata.js';
import { runOutcomeOf } from './outcome.js';
import { LEFT_OUT_ANNOTATION, RepeatLimits } from './repeat-limits.js';
import { placeOf, selectRepeats } from './repeats.js';
import { readSnapScreenshots } from './snap.js';
import {
  createTestContextFile,
  removeTestContextFile,
  TEST_CONTEXT_FILE_ENV,
  testContextRequested,
  writeTestContextRun,
} from './test-context-run.js';
import { annotationsOf, declaredTestOf, toAttempt, type TranslationContext } from './translate.js';
import { VERSION } from './version.js';

/** The most a screenshot says about its test: the limits of the Snap API. */
const MAX_SNAP_TITLE_SEGMENTS = 50;
const MAX_SNAP_TEXT_LENGTH = 1024;
const MAX_SNAP_CASE_IDS = 20;

const SNAP_OPTION_MISSING =
  'This sharded run sends Probara Snap screenshots without the snap option: set snap: true (PROBARA_SNAP=true) in every shard, or the build will not complete when a shard takes no screenshot';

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

const SNAP_SDK = { name: '@probara/playwright-reporter', version: VERSION };

/** What a screenshot says of its test beyond the result: where it is declared, its retries, annotations and tags. */
function snapTestFactsOf(
  test: TestCase,
  result: TestResult,
): Partial<NonNullable<SnapScreenshotInput['test']>> {
  const { line, column } = test.location;
  const annotations = annotationsOf(test, result)
    .filter(({ type }) => type !== CASE_ANNOTATION)
    .map(({ type, description }) => (description === undefined ? { type } : { type, description }));
  const tags = (test as { tags?: readonly string[] }).tags ?? [];
  return {
    line,
    column,
    retries: test.retries,
    ...(annotations.length === 0 ? {} : { annotations }),
    ...(tags.length === 0 ? {} : { tags: [...tags] }),
  };
}

/** The test of a screenshot: its key and cases as the report sends them, and the attempt. */
function snapTestOf(
  input: TestResultInput,
  retry: number,
  rootDir: string | undefined,
): NonNullable<SnapScreenshotInput['test']> {
  const { identity } = input;
  const ids = [
    ...(input.caseDisplayId === undefined ? [] : [input.caseDisplayId]),
    ...(input.caseDisplayIds ?? []),
  ].slice(0, MAX_SNAP_CASE_IDS);
  const automationKey =
    input.automationKey ?? buildAutomationKey(identity, rootDir === undefined ? {} : { rootDir });
  return {
    automationKey,
    ...(ids.length === 0 ? {} : { caseDisplayIds: ids }),
    titlePath: identity.titlePath
      .slice(0, MAX_SNAP_TITLE_SEGMENTS)
      .map((segment) => segment.slice(0, MAX_SNAP_TEXT_LENGTH)),
    ...(identity.file === undefined ? {} : { file: identity.file.slice(0, MAX_SNAP_TEXT_LENGTH) }),
    retry,
  };
}

const REPEAT_EACH_MISSING =
  'repeatNewTests needs the copies of repeatEach: set repeatEach: 11 in playwright.config, and only the new tests use them';

const REPEATS_FIXTURE_MISSING =
  'import test from @probara/playwright-reporter/repeats to repeat by how long the first attempt took';

const PREPROCESS_MISSING =
  'repeatNewTests needs Playwright 1.62 or later: no copy of repeatEach was left out, and none is reported as a repeat';

const MAX_FAILURES_COUNT =
  'maxFailures (-x): Playwright would count the afterEach hook of a repeat that is left out';

const NO_REPEAT_TOO_LATE = `probara.noRepeat() came too late, as the repeats of the test were already chosen: annotate the test with { type: '${NO_REPEAT_ANNOTATION}' }, or ${REPEATS_FIXTURE_MISSING}`;

const NO_REPEAT_WITH_MAX_FAILURES = `probara.noRepeat() came too late, as with maxFailures (-x) the repeats are chosen before the run: annotate the test with { type: '${NO_REPEAT_ANNOTATION}' }`;

/** Whether an attempt called `probara.noRepeat()`, or added its annotation. */
function saysNoRepeat(test: TestCase, result: TestResult): boolean {
  return (
    annotationsOf(test, result).some(({ type }) => type === NO_REPEAT_ANNOTATION) ||
    readMetadata(result.attachments).metadata.noRepeat
  );
}

function isCopy(test: TestCase): boolean {
  return test.repeatEachIndex > 0;
}

/** The first line of an error of Playwright, without its colors. */
function stripped(message: string): string {
  // eslint-disable-next-line no-control-regex
  return message.replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0] ?? '';
}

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
 * `reporter: [['list'], ['@probara/playwright-reporter']]`. It never throws into Playwright, and
 * reporting failures are logged on stderr. It changes Playwright's exit code in one case only: every
 * failure is a test quarantined in Probara, or a new test that passed when repeated.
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
  /** The Snap build name and nonce of the options, when set. */
  private snapBuild: { buildName?: string; nonce?: string } = {};
  /** The `snap` option: a shard of a sharded run is sent even without screenshots. */
  private snap = false;
  /** The Playwright of the run, as the automation library of each screenshot. */
  private automationLibrary: SnapScreenshotInput['automationLibrary'];
  /** `config.shard` as Probara Snap counts it: the index from 0. */
  private shard: { index: number; total: number } | undefined;
  /** The Snap screenshots of the last attempt of each test, by test, in the order they ended. */
  private readonly snaps = new Map<string, SnapScreenshotInput[]>();
  /** The run of the test context being opened: results wait for it, in the order they ended. */
  private opening: Promise<void> | undefined;
  private readonly waiting: [TestCase, TestResult][] = [];
  private config: FullConfig | undefined;
  private suite: Suite | undefined;
  /** The errors outside a test, for the exit code. */
  private readonly errors: string[] = [];
  /** The last failed attempt of each test, as handed to core, for the exit code. */
  private readonly failedAttempts = new Map<TestCase, TestResultInput>();
  /** The new tests this run repeats, by {@link placeOf}. */
  private repeated: ReadonlySet<string> = new Set();
  private failOnFlakyNewTests = false;
  /** Tells the copies of the new tests whether to run, by how long the first attempt took. */
  private limits: RepeatLimits | undefined;
  /** The copies that ended without running. */
  private readonly leftOut = new Set<TestCase>();
  /** `preprocess` chose which copies of `repeatEach` run. */
  private copiesChosen = false;
  /** The file the run of the test context is handed to the workers in. */
  private testContextFile: string | undefined;

  constructor(options: ProbaraPlaywrightOptions = {}) {
    this.options = options;
  }

  printsToStdio(): boolean {
    return false;
  }

  /**
   * With `repeatNewTests` set, keeps the copies `repeatEach` made of the tests the project does not
   * know, and leaves out every other copy. Called by Playwright 1.62 and later, before `onBegin`.
   */
  async preprocess({
    config,
    suite,
    testRun,
  }: {
    config: FullConfig;
    suite: Suite;
    testRun: TestRun;
  }): Promise<void> {
    try {
      const request = repeatNewTestsRequest(this.options);
      if (request === 'turned-off') {
        for (const test of suite.allTests()) if (isCopy(test)) testRun.exclude(test);
      }
      if (request !== 'asked') return;
      this.copiesChosen = true;
      const setup = resolveSetup(this.options, config);
      const plan = await loadRepeatPlan(setup.core);
      const selection = selectRepeats(suite, plan, {
        rootDir: resolve(setup.core.rootDir ?? config.rootDir),
        maxFailures: config.maxFailures,
        identityOf: (test) => declaredTestOf(test, setup.projectCodes),
      });
      // Read before the copies are left out: Playwright takes them from the suite.
      const hasCopies = suite.allTests().some(isCopy);
      for (const test of selection.excluded) testRun.exclude(test);
      this.repeated = selection.repeated;
      this.failOnFlakyNewTests = plan?.failOnFlaky === true;
      if (plan !== undefined && selection.measured.length > 0) {
        const rules = createRepeatRules(plan);
        this.limits = new RepeatLimits(selection.measured, (durationMs) =>
          rules.repeatsAfter(durationMs),
        );
      }
      if (selection.tooMany) {
        setup.core.logger?.warn(
          `${selection.newTests} tests look new, too many to trust the list: none is repeated`,
        );
      } else if (selection.repeatedTests > 0) {
        setup.core.logger?.info(
          `Repeating ${selection.repeatedTests} new ${selection.repeatedTests === 1 ? 'test' : 'tests'}`,
        );
        if (selection.byTimeout > 0) {
          setup.core.logger?.info(
            `${selection.byTimeout} of them by their timeout: ${REPEATS_FIXTURE_MISSING}`,
          );
        }
        if (selection.byMaxFailures > 0) {
          setup.core.logger?.warn(
            `${selection.byMaxFailures} of them by their timeout, as the run has ${MAX_FAILURES_COUNT}`,
          );
        }
      } else if (selection.newTests > 0 && !hasCopies) {
        setup.core.logger?.warn(REPEAT_EACH_MISSING);
      }
      if (selection.heldBack > 0) {
        setup.core.logger?.info(
          selection.heldBack === 1
            ? '1 new test does not repeat: its serial group has tests that do not'
            : `${selection.heldBack} new tests do not repeat: their serial groups have tests that do not`,
        );
      }
    } catch (error) {
      this.logError(`Could not choose the new tests to repeat: ${messageOf(error)}`);
    }
  }

  onBegin(config: FullConfig, suite?: Suite): void {
    try {
      this.config = config;
      this.suite = suite;
      this.limits?.runsHere(new Set(suite?.allTests().map(({ id }) => id)));
      const options: unknown = this.options;
      if (typeof options !== 'object' || options === null) {
        // Core turns reporting off with a problem for options that are not an object.
        this.probara = createReporter(options as ReporterOptions);
        return;
      }
      const setup = resolveSetup(this.options, config);
      this.context = { projectCodes: setup.projectCodes, captureOutput: setup.captureOutput };
      this.logger = setup.core.logger;
      this.core = setup.core;
      if (!this.copiesChosen && repeatNewTestsRequest(this.options) === 'asked') {
        setup.core.logger?.warn(PREPROCESS_MISSING);
      }
      this.snapBuild = {
        ...(setup.snapBuildName === undefined ? {} : { buildName: setup.snapBuildName }),
        ...(setup.snapNonce === undefined ? {} : { nonce: setup.snapNonce }),
      };
      this.snap = setup.snap;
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
      if (
        testContextRequested() &&
        resolveConfig(setup.core, setup.core.env ?? process.env, { forkReports: true }).ok
      ) {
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

  onTestBegin(test: TestCase, result: TestResult): void {
    try {
      this.limits?.began(test.id, result.retry);
    } catch (error) {
      this.logError(`Could not limit the repeats of ${titleOf(test)}: ${messageOf(error)}`);
    }
  }

  /** Called once per attempt: every retry is a result of its own, in attempt order. */
  onTestEnd(test: TestCase, result: TestResult): void {
    try {
      this.limitRepeats(test, result);
      if (this.isLeftOut(test, result)) {
        this.leftOut.add(test);
        return;
      }
      if (this.saysNothing(test, result)) return;
    } catch (error) {
      this.logError(`Could not limit the repeats of ${titleOf(test)}: ${messageOf(error)}`);
    }
    if (this.opening !== undefined) {
      this.waiting.push([test, result]);
      return;
    }
    this.reportAttempt(test, result);
  }

  /** Lets the first attempt of a new test decide how many of its copies run. */
  private limitRepeats(test: TestCase, result: TestResult): void {
    if (saysNoRepeat(test, result)) {
      if (this.limits?.asks(test.id) === true) this.limits.never(test.id);
      else if (this.repeated.has(placeOf(test)) && !this.isLeftOut(test, result)) {
        const limited = (this.config?.maxFailures ?? 0) > 0;
        this.session.warnOnce(
          limited ? NO_REPEAT_WITH_MAX_FAILURES : NO_REPEAT_TOO_LATE,
          titleOf(test),
        );
      }
    }
    const strategy = (this.config as { retryStrategy?: unknown } | undefined)?.retryStrategy;
    const failed = result.status !== test.expectedStatus;
    this.limits?.ended(test.id, {
      retry: result.retry,
      outcome: result.status === 'skipped' ? 'skipped' : failed ? 'failed' : 'ran',
      durationMs: result.duration,
      retriesNext:
        result.retry < test.retries && (strategy === undefined || strategy === 'immediate'),
    });
  }

  /**
   * Whether an attempt is of a copy that was one too many. After an `afterEach` hook that failed in
   * one, Playwright skips the rest of its serial group without asking.
   */
  private isLeftOut(test: TestCase, result: TestResult): boolean {
    return (
      annotationsOf(test, result).some(({ type }) => type === LEFT_OUT_ANNOTATION) ||
      (result.status === 'skipped' &&
        this.limits?.leavesOut(test.id, test.repeatEachIndex) === true)
    );
  }

  /** Whether an attempt that did not end, or not begin, comes after one of the same test that did. */
  private saysNothing(test: TestCase, result: TestResult): boolean {
    if (result.status === 'interrupted') return result.retry > 0 || isCopy(test);
    const neverRan = result.status === 'skipped' && test.expectedStatus !== 'skipped';
    return neverRan && isCopy(test) && this.repeated.has(placeOf(test));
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
      const input = this.repeated.has(placeOf(test))
        ? { ...attempt.input, repeat: 'new_test' as const }
        : attempt.input;
      this.probara.addResult(input);
      if (input.status === 'failed') this.failedAttempts.set(test, input);
      this.collectSnaps(test, result, attempt.input);
    } catch (error) {
      // A reporter must never break the test run: this attempt is lost, and the log says why.
      this.logError(`Could not report an attempt of ${titleOf(test)}: ${messageOf(error)}`);
    }
  }

  /** An error outside a test: a file that does not load, a worker or a global hook that fails. */
  onError(error: TestError): void {
    this.errors.push(stripped(error.message ?? error.value ?? 'An error outside a test'));
  }

  async onEnd(result?: FullResult): Promise<{ status?: FullResult['status'] } | undefined> {
    try {
      await this.opening;
      this.closeTestContext();
      this.logResults();
      const outcome = this.outcome(result);
      const summary = await this.probara?.complete(outcome);
      await this.uploadSnaps(summary?.run?.ulid);
      const onlyLeftOutFailed = result?.status === 'failed' && outcome?.originalExitCode === 0;
      return onlyLeftOutFailed || summary?.quarantine?.status === 'excused'
        ? { status: 'passed' }
        : undefined;
    } catch (error) {
      // `complete()` never rejects; this only guards the reporter's own code.
      this.logError(`Could not finish reporting: ${messageOf(error)}`);
      return undefined;
    } finally {
      this.closeLimits();
    }
  }

  private closeLimits(): void {
    try {
      this.limits?.close();
    } catch {
      // A folder left in the temp directory never breaks the run.
    }
    this.limits = undefined;
  }

  private outcome(result: FullResult | undefined): ReturnType<typeof runOutcomeOf> | undefined {
    const { config, suite } = this;
    if (config === undefined || suite === undefined || result === undefined) return undefined;
    return runOutcomeOf({
      config,
      suite,
      status: result.status,
      errors: this.errors,
      failedAttempts: this.failedAttempts,
      leftOut: this.leftOut,
      repeated: {
        failOnFlaky: this.failOnFlakyNewTests,
        groupOf: (test) => {
          const place = placeOf(test);
          return this.repeated.has(place) ? place : undefined;
        },
      },
    });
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
   * Keeps the Snap screenshots of this attempt as those of its test: a retry takes them again, so
   * the last attempt replaces the ones before. Nothing is kept while reporting is off.
   */
  private collectSnaps(test: TestCase, result: TestResult, input: TestResultInput): void {
    if (this.probara?.enabled !== true) return;
    const screenshots = readSnapScreenshots(result.attachments);
    const key = (test as { id?: string }).id ?? JSON.stringify(test.titlePath());
    if (screenshots.length === 0) {
      this.snaps.delete(key);
      return;
    }
    const taken = {
      ...snapTestOf(input, result.retry, this.core?.rootDir),
      ...snapTestFactsOf(test, result),
    };
    const automationLibrary = this.automationLibrary;
    this.snaps.delete(key);
    this.snaps.set(
      key,
      screenshots.map((screenshot, captureIndex) => ({
        ...screenshot,
        ...(automationLibrary === undefined ? {} : { automationLibrary }),
        test: { ...taken, captureIndex },
      })),
    );
  }

  /**
   * Sends the screenshots as one shard of a Snap build; core logs the build or the failure. With
   * the `snap` option, a shard of a sharded run is sent without screenshots too: its build waits
   * for every shard. Without it, a run that took none sends and logs nothing.
   */
  private async uploadSnaps(runUlid: string | undefined): Promise<void> {
    const screenshots = [...this.snaps.values()].flat();
    const sharded = this.shard !== undefined && this.shard.total > 1;
    if (this.core === undefined || (screenshots.length === 0 && !(sharded && this.snap))) return;
    if (sharded && !this.snap) this.logger?.warn(SNAP_OPTION_MISSING);
    await uploadSnapScreenshots({
      ...this.core,
      ...this.snapBuild,
      sdk: SNAP_SDK,
      screenshots,
      ...(this.shard === undefined ? {} : { shard: this.shard }),
      ...(runUlid === undefined ? {} : { runUlid }),
    });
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
