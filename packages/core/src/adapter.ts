/**
 * What every test framework adapter does around `createReporter`: resolving its setup, counting
 * what it hands to core for its `Sending N results` line, warning once per problem, and logging its
 * own errors without the token.
 */
import { parseCaseDisplayId } from './case-ids.js';
import {
  applyStatusRules,
  resolveBooleanSetting,
  resolveConfig,
  type ConfigResolution,
  type ProbaraOptions,
  type StatusRules,
} from './config.js';
import { createConsoleLogger, redact, type Logger } from './logger.js';
import type { TestResultInput } from './result.js';
import type { ReporterOptions } from './reporter.js';
import { isOptionsObject, secretsOf, SNAP_ONLY, type RuntimeOptions } from './runtime.js';
import { verdictFileOf, writeRunVerdict } from './run-verdict.js';
import { resolveSnapConnection } from './snap-credentials.js';
import { snapUploadFailure } from './snap-settings.js';
import type { SnapSummary } from './snap.js';
import type { UploadOptions } from './upload.js';

type Env = NonNullable<RuntimeOptions['env']>;

/** What {@link resolveAdapterSetup} needs from the adapter besides the user's options. */
export interface AdapterSetupContext {
  /** The directory test files are relative to when the options set no `rootDir`: the framework's. */
  rootDir: string;
  /** The adapter and its version, sent in the User-Agent (`probara-jest-reporter/0.1.0`). */
  clientName: string;
  /** Problems of the adapter's own settings, its Snap options aside: they turn reporting off like core's. */
  adapterProblems?: readonly string[] | undefined;
  /** The run takes part in Probara Snap. */
  snap?: boolean | undefined;
  /**
   * The screenshots are taken even without a connection to Probara: the run saves them in a folder, or
   * must fail when they cannot be sent (see `snapSetupOf`).
   */
  snapOffline?: boolean | undefined;
  /** The run fails when its screenshots are not sent (`snapFailOnUploadFailure`). */
  snapRequired?: boolean | undefined;
  /** Problems of the Snap options: they turn reporting off too. */
  snapProblems?: readonly string[] | undefined;
  /**
   * The stream the console logger writes every level to: stderr unless the adapter says otherwise
   * (Cypress relays its plugin's stderr in a way that can drop the last lines of a run).
   */
  logStream?: LogStream | undefined;
  /** What the upload of the reports says of the framework: its name and version, its shard. */
  upload?: UploadOptions | undefined;
}

/** The one stream an adapter's console logger writes every level to. */
export type LogStream = 'stdout' | 'stderr';

/** The console logger of an adapter, every level on `stream`. */
function adapterConsoleLogger(debug: boolean, stream: LogStream): Logger {
  return createConsoleLogger(
    stream === 'stdout' ? { debug, stdout: true } : { debug, stderr: true },
  );
}

/** What an adapter needs once its framework began the run. */
export interface AdapterSetup {
  /** The options of `createReporter`. */
  core: ReporterOptions;
  /**
   * The project codes whose case ids are read from titles: the configured project, then those of
   * `projects`. Read even while reporting is off, for the results file.
   */
  projectCodes: string[];
  /**
   * Without an API token, the job can still sign in to Snap (see `uploadSnapScreenshots`), or takes its screenshots
   * offline: the reporter of `core` sends no results, and the adapter collects and uploads the screenshots all the same.
   */
  snapOnly: boolean;
  /**
   * Why the run must fail: a Snap option that cannot be used, when the run `takesPart` in Snap (the `snap` option, or a
   * screenshot it took), and then nothing can be sent; else what its upload answered (`undefined` before it). Only
   * with `snapRequired`, and never while reporting is turned off. By default nothing changes the outcome of the tests.
   * `probara run` hears of a run that must fail, so quarantine never excuses it.
   */
  snapFailure: (
    summary: Pick<SnapSummary, 'status' | 'error'> | undefined,
    takesPart: boolean,
  ) => string | undefined;
  /** Core's `statusMapping` and `statusFilter`, once reporting can be on. */
  statusRules: StatusRules | undefined;
}

/**
 * The project codes whose ids are read from titles: the project, then those of `projects`. While
 * reporting is off, they are still read (as if it were on, without the token) for the results file,
 * whose results keep their case links.
 */
function projectCodesOf(resolution: ConfigResolution, options: ProbaraOptions, env: Env): string[] {
  const probe =
    resolution.ok || !resolution.disabled
      ? resolution
      : resolveConfig({ ...options, enabled: true, apiToken: 'PROBARA-TITLE-IDS' }, env);
  if (!probe.ok) return [];
  return [probe.config.projectId, ...probe.config.projects.map((project) => project.projectId)];
}

function canSignInToSnap(options: ProbaraOptions, env: Env): boolean {
  const { resolution, login } = resolveSnapConnection(options, env);
  return login !== undefined && resolution.ok;
}

function isTurnedOff(resolution: ConfigResolution): boolean {
  return !resolution.ok && resolution.disabled && resolution.cause === 'disabled';
}

/** Tells `probara run`, when it started the tests, that quarantine must not excuse this run. */
function objectToExcuse(env: Env, client: string, logger: Logger): void {
  const file = verdictFileOf(env);
  if (
    file === undefined ||
    writeRunVerdict(file, { client, status: 'snap_failed', exitCodes: [] })
  ) {
    return;
  }
  logger.warn('Could not tell probara run that this run must fail');
}

/** Why the job sends its screenshots alone, or `undefined` when it does not. */
function snapOnlyReason(
  options: ProbaraOptions,
  env: Env,
  resolution: ConfigResolution,
  { offline, problems }: { offline: boolean; problems: readonly string[] },
): string | undefined {
  if (!resolution.ok && problems.length === 0 && canSignInToSnap(options, env)) {
    return 'The API token is not set: this job sends only its Snap screenshots, not its test results';
  }
  if (!offline || isTurnedOff(resolution) || (resolution.ok && problems.length === 0)) {
    return undefined;
  }
  const reasons = resolution.ok
    ? problems
    : resolution.disabled
      ? [resolution.reason]
      : [...resolution.problems, ...problems];
  const reason = reasons.join('; ');
  return `This job sends no test results: ${reason}`;
}

/**
 * The setup of an adapter's run: core's options with `rootDir` defaulting to the framework's, the
 * adapter's client name, a logger at the resolved `debug` on the context's `logStream` (stderr by
 * default: stdout belongs to the test framework) unless the options give one, and the adapter's problems; plus the project codes and
 * the status rules the adapter counts results with. `options` are the user's, without the settings
 * only the adapter has. Throws only if reading the options does.
 */
export function resolveAdapterSetup(
  options: ProbaraOptions & RuntimeOptions,
  context: AdapterSetupContext,
): AdapterSetup {
  const env = options.env ?? process.env;
  const resolved: ProbaraOptions & RuntimeOptions = {
    ...options,
    rootDir: options.rootDir ?? context.rootDir,
    clientName: context.clientName,
  };
  const resolution = resolveConfig(resolved, env, { forkReports: true });
  const debug = resolution.ok
    ? resolution.config.debug
    : (resolveBooleanSetting(options.debug, 'debug', 'PROBARA_DEBUG', env).value ?? false);
  const logger: Logger =
    options.logger ?? adapterConsoleLogger(debug, context.logStream ?? 'stderr');
  const snapProblems = context.snapProblems ?? [];
  const adapterProblems = [...(context.adapterProblems ?? []), ...snapProblems];
  const required = context.snapRequired === true;
  // A run that must send its screenshots takes them all the same, to know whether it took any.
  const snapOnly =
    context.snap === true && (snapProblems.length === 0 || required)
      ? snapOnlyReason(resolved, env, resolution, {
          offline: context.snapOffline === true,
          problems: adapterProblems,
        })
      : undefined;
  return {
    core: {
      ...resolved,
      logger,
      ...(context.upload === undefined ? {} : { upload: context.upload }),
      ...(adapterProblems.length === 0 ? {} : { adapterProblems }),
      ...(snapOnly === undefined ? {} : { [SNAP_ONLY]: snapOnly }),
    },
    snapOnly: snapOnly !== undefined,
    snapFailure: (summary, takesPart) => {
      if (!required || isTurnedOff(resolution)) return undefined;
      const failure = snapUploadFailure(takesPart ? snapProblems : [], summary);
      if (failure !== undefined) objectToExcuse(env, context.clientName, logger);
      return failure;
    },
    projectCodes: projectCodesOf(resolution, resolved, env),
    statusRules: resolution.ok ? resolution.config : undefined,
  };
}

/**
 * Whether every case `input` links belongs to a project that is neither the configured one nor one
 * of `projects` (`projectCodes`): core drops each of those results (see `projectOfCase`).
 */
export function linksOnlyUnlistedProjects(
  input: TestResultInput,
  projectCodes: readonly string[],
): boolean {
  const ids =
    input.caseDisplayIds ?? (input.caseDisplayId === undefined ? [] : [input.caseDisplayId]);
  if (projectCodes.length === 0 || ids.length === 0) return false;
  return ids.every((id) => {
    const code = parseCaseDisplayId(id.trim())?.projectCode;
    return code !== undefined && !projectCodes.includes(code);
  });
}

/** What an adapter session counts with; each part can come later than the session. */
export interface AdapterSessionOptions {
  /** Where `warnOnce` writes; nothing is written without one. */
  logger?: Logger | undefined;
  /** Core's status rules (`AdapterSetup.statusRules`); none by default. */
  statusRules?: StatusRules | undefined;
  /** The configured project codes (`AdapterSetup.projectCodes`). */
  projectCodes?: readonly string[] | undefined;
}

/** The bookkeeping of one adapter run. */
export interface AdapterSession {
  /** A warning the first time, then at debug: the same problem tends to repeat in every test. */
  warnOnce(message: string, where: string): void;
  /** Counts an attempt `probara.ignore()` left out (not handed to core). */
  countIgnored(): void;
  /**
   * Counts a result handed to `addResult` as core sends it: mapped by `statusMapping`, left out by
   * `statusFilter` (a slug the organization does not have counts as asked for), or dropped as linked only to cases of unlisted projects. `test` identifies its
   * test, so the attempts of one test count as one test.
   */
  count(input: TestResultInput, test: unknown): void;
  /**
   * `Sending 3 results of 2 tests (1 passed, 1 failed, 1 skipped, 0 blocked)`, any other status
   * after them, then what was left out; `undefined` when nothing was counted. Log it at info before `complete()`, and only while
   * the reporter is `enabled` (core logs the results file it writes instead).
   */
  summaryLine(): string | undefined;
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

/** The counts and warnings of one adapter run, for its `Sending N results` line. */
export function createAdapterSession(options: AdapterSessionOptions = {}): AdapterSession {
  const rules: StatusRules = options.statusRules ?? { statusMapping: {}, statusFilter: [] };
  const projectCodes = options.projectCodes ?? [];
  const warned = new Set<string>();
  const tests = new Set<unknown>();
  const counts = new Map([
    ['passed', 0],
    ['failed', 0],
    ['skipped', 0],
    ['blocked', 0],
  ]);
  let filtered = 0;
  let ignored = 0;
  let dropped = 0;

  return {
    warnOnce(message, where) {
      if (warned.has(message)) {
        options.logger?.debug(`${message} (${where})`);
        return;
      }
      warned.add(message);
      options.logger?.warn(`${message} (first seen in ${where}; repeats are logged at debug)`);
    },
    countIgnored() {
      ignored += 1;
    },
    count(input, test) {
      const { status, filtered: left } = applyStatusRules(input.status, rules, input);
      if (left) filtered += 1;
      else if (linksOnlyUnlistedProjects(input, projectCodes)) dropped += 1;
      else {
        tests.add(test);
        counts.set(status, (counts.get(status) ?? 0) + 1);
      }
    },
    summaryLine() {
      const results = [...counts.values()].reduce((total, count) => total + count, 0);
      const statuses = [...counts].map(([status, count]) => `${count} ${status}`).join(', ');
      if (results + filtered + ignored + dropped === 0) return undefined;
      const left = [
        ...(filtered === 0 ? [] : [`; ${filtered} left out by statusFilter`]),
        ...(ignored === 0 ? [] : [`; ${ignored} ignored with probara.ignore()`]),
        ...(dropped === 0 ? [] : [`; ${dropped} linked only to cases of unlisted projects`]),
      ].join('');
      return `Sending ${plural(results, 'result')} of ${plural(tests.size, 'test')} (${statuses})${left}`;
    },
  };
}

/**
 * Logs one error line of the adapter, without the token of `options` or of its environment, even
 * before its setup is known: to `logger`, else the options' logger, else the console on `stream`
 * (stderr unless the adapter logs on stdout). Never throws.
 */
export function logAdapterError(
  message: string,
  options: unknown,
  logger?: Logger,
  stream: LogStream = 'stderr',
): void {
  try {
    const given: ProbaraOptions & RuntimeOptions = isOptionsObject(options) ? options : {};
    const env = given.env ?? process.env;
    const target = logger ?? given.logger ?? adapterConsoleLogger(false, stream);
    target.error(redact(message, secretsOf(given, env)));
  } catch {
    // Logging must never break the test run either.
  }
}
