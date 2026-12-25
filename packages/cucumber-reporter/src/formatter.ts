/**
 * The Cucumber formatter: every attempt of every scenario is handed to `@probara/core`, which sends
 * them to Probara in reports of up to 500 results: a full report goes out during the run, the rest at
 * its end. cucumber-js loads it by name (`--format @probara/cucumber-reporter`). It writes nothing to
 * stdout and never throws into cucumber-js: reporting failures are logged on stderr. It changes the
 * exit code in one case only: every failure is a scenario quarantined in Probara, or a new one that
 * passed when repeated (`outcome.ts`).
 */
import { Formatter, type IFormatterOptions } from '@cucumber/cucumber';
import {
  createAdapterSession,
  createReporter,
  logAdapterError,
  type AdapterSession,
  type Logger,
  type ProbaraReporter,
  type ReporterOptions,
  type TestResultInput,
} from '@probara/core';
import { resolveSetup } from './options.js';
import {
  endedScenario,
  excuseExitCode,
  fixedExitCode,
  runOutcomeOf,
  type EndedScenario,
} from './outcome.js';
import { repeatChannel } from './repeats.js';
import { toAttempt } from './translate.js';

/** The messages the formatter reads: the attempts of the scenarios, the run hooks and the end. */
interface EnvelopeLike {
  readonly testCaseStarted?: {
    readonly id: string;
    readonly timestamp: { readonly seconds: number; readonly nanos: number };
  };
  readonly testCaseFinished?: {
    readonly testCaseStartedId: string;
    readonly willBeRetried: boolean;
  };
  readonly testRunHookFinished?: {
    readonly result: { readonly status: string; readonly message?: string | undefined };
  };
  readonly testRunFinished?: { readonly success: boolean; readonly exception?: unknown };
}

const NANOSECONDS_PER_MS = 1_000_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Sends every result of a Cucumber run to Probara. Its options are read from the `probara` key of the
 * format options: `formatOptions: { probara: { ... } }` in the Cucumber configuration.
 */
export default class ProbaraCucumberFormatter extends Formatter {
  /** The formatter's options as the configuration gave them, for logging without the token. */
  private readonly given: unknown;
  /** The directory the feature paths are relative to: the `rootDir` option, else where Cucumber runs. */
  private rootDir: string;
  private projectCodes: readonly string[] = [];
  private probara: ProbaraReporter | undefined;
  private logger: Logger | undefined;
  /** What was handed to core, for the `Sending N results` line, and the warnings given once. */
  private session: AdapterSession = createAdapterSession();
  /** The start time of each test case attempt still running, by its `testCaseStarted` id. */
  private readonly startedAt = new Map<string, Date>();
  /** How many attempts of each scenario ended, its repeats included. */
  private readonly attempts = new Map<string, number>();
  private readonly ended: EndedScenario[] = [];
  private readonly hookFailures: string[] = [];
  private runFinished: { success: boolean; exception?: unknown } | undefined;

  constructor(options: IFormatterOptions) {
    super(options);
    const raw: unknown = options.parsedArgvOptions.probara;
    this.given = raw;
    this.rootDir = options.cwd;
    this.start(raw);
    options.eventBroadcaster.on('envelope', (envelope: EnvelopeLike) => {
      this.onEnvelope(envelope);
    });
  }

  override async finished(): Promise<void> {
    try {
      this.logResults();
      const repeated = repeatChannel().repeated;
      const summary = await this.probara?.complete({
        ...runOutcomeOf({
          scenarios: this.ended,
          finished: this.runFinished,
          hookFailures: this.hookFailures,
          repeated: repeated?.pickles ?? new Set(),
          failOnFlaky: repeated?.failOnFlaky === true,
        }),
        exitCodeFixed: fixedExitCode(process.argv),
      });
      if (summary?.quarantine?.status === 'excused') {
        excuseExitCode((message) => {
          this.logger?.warn(message);
        });
      }
    } catch (error) {
      // `complete()` never rejects; this only guards the formatter's own code.
      this.logError(`Could not finish reporting: ${messageOf(error)}`);
    }
    try {
      // Closes the file of a formatter with a path; nothing to close on stdout.
      await super.finished();
    } catch (error) {
      this.logError(`Could not close the formatter output: ${messageOf(error)}`);
    }
  }

  /** Sets up core for the run, or turns reporting off with a message when that fails. */
  private start(raw: unknown): void {
    try {
      const own: unknown = raw ?? {};
      if (typeof own !== 'object' || own === null) {
        // Core turns reporting off with a problem for options that are not an object.
        this.probara = createReporter(own as ReporterOptions);
        return;
      }
      const setup = resolveSetup(own, this.rootDir);
      this.rootDir = setup.core.rootDir ?? this.rootDir;
      this.projectCodes = setup.projectCodes;
      this.logger = setup.core.logger;
      for (const warning of setup.warnings) this.logger?.warn(warning);
      this.session = createAdapterSession({
        logger: setup.core.logger,
        statusRules: setup.statusRules,
        projectCodes: setup.projectCodes,
      });
      this.probara = createReporter(setup.core);
      const channel = repeatChannel();
      channel.core = this.probara.enabled ? setup.core : undefined;
      channel.cwd = this.cwd;
      channel.rootDir = this.rootDir;
      channel.repeated = undefined;
    } catch (error) {
      // A formatter must never break the test run: nothing is reported, and the log says why.
      this.probara = undefined;
      this.logError(`Probara reporting is off: the formatter could not start: ${messageOf(error)}`);
    }
  }

  private onEnvelope(envelope: EnvelopeLike): void {
    try {
      const started = envelope.testCaseStarted;
      if (started !== undefined) {
        const { seconds, nanos } = started.timestamp;
        this.startedAt.set(started.id, new Date(seconds * 1000 + nanos / NANOSECONDS_PER_MS));
      }
      const finished = envelope.testCaseFinished;
      if (finished !== undefined) {
        this.onAttemptFinished(finished.testCaseStartedId, finished.willBeRetried);
      }
      const hook = envelope.testRunHookFinished?.result;
      if (hook?.status === 'FAILED') {
        this.hookFailures.push(
          `A BeforeAll or AfterAll hook failed: ${hook.message?.split('\n')[0] ?? 'no message'}`,
        );
      }
      this.runFinished = envelope.testRunFinished ?? this.runFinished;
    } catch (error) {
      // A formatter must never break the test run: this attempt is lost, and the log says why.
      this.logError(`Could not report an attempt: ${messageOf(error)}`);
    }
  }

  /** Called once per attempt: every retry is a result of its own, in attempt order. */
  private onAttemptFinished(testCaseStartedId: string, willBeRetried: boolean): void {
    const startedAt = this.startedAt.get(testCaseStartedId);
    this.startedAt.delete(testCaseStartedId);
    // Sent, or written to the results file while reporting is off.
    if (this.probara?.acceptsResults !== true) return;
    const attempt = this.eventDataCollector.getTestCaseAttempt(testCaseStartedId);
    const { input: result, problems } = toAttempt(attempt, {
      cwd: this.cwd,
      rootDir: this.rootDir,
      projectCodes: this.projectCodes,
      startedAt,
    });
    const { id, name } = attempt.pickle;
    const count = (this.attempts.get(id) ?? 0) + 1;
    this.attempts.set(id, count);
    const input: TestResultInput | undefined =
      result === undefined
        ? undefined
        : {
            ...result,
            attempt: count,
            ...(repeatChannel().repeated?.pickles.has(id) === true ? { repeat: 'new_test' } : {}),
          };
    if (!willBeRetried) this.ended.push(endedScenario(attempt, input));
    for (const problem of problems) this.session.warnOnce(problem, name);
    if (input === undefined) return;
    // Counted as core sends it: mapped by statusMapping, then left out by statusFilter.
    this.session.count(input, id);
    this.probara.addResult(input);
  }

  /** One error line on stderr, without the token, even before the logger is known. */
  private logError(message: string): void {
    logAdapterError(message, this.given, this.logger);
  }

  /**
   * `Sending 4 results of 4 tests (4 passed, 0 failed, 0 skipped, 0 blocked)`, with the statuses core
   * sends, and the attempts left out, before core logs the run.
   */
  private logResults(): void {
    // Core logs the results file it writes instead.
    if (this.probara?.enabled !== true) return;
    const line = this.session.summaryLine();
    if (line !== undefined) this.logger?.info(line);
  }
}
