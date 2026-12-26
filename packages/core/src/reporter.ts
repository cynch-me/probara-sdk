/** The reporter session: buffers results and sends them as reports into one run. */
import type {
  CommitAttachmentItem,
  ReportRequest,
  ReportResponse,
  ReportResultEntry,
  ReportUpload,
  StagedAttachment,
  StatusOutcome,
  UnmatchedReason,
} from './api.js';
import {
  groupStageRequests,
  loadAttachment,
  prepareAttachments,
  type AttachmentProblem,
  type PreparedAttachment,
} from './attachments.js';
import {
  createIdempotencyKey,
  ProbaraApiError,
  type AttachmentUpload,
  type ProbaraClient,
} from './client.js';
import { closeCiRun } from './close-run.js';
import { parseCaseDisplayId } from './case-ids.js';
import { readCodeowners } from './codeowners.js';
import { resolve } from 'node:path';
import {
  applyStatusRules,
  resolveConfig,
  type ProbaraOptions,
  type ResolvedConfig,
  type ResolvedRun,
} from './config.js';
import { findRunCases, type FailedTest } from './failed-tests.js';
import { findRepositoryRoot } from './git.js';
import { createConsoleLogger, redact, type Logger } from './logger.js';
import {
  MAX_ATTACHMENTS_PER_RESULT,
  MAX_CASE_STEPS_PER_REPORT,
  MAX_CASE_TAGS_PER_REPORT,
  MAX_RESULT_STEPS_PER_REPORT,
} from './limits.js';
import {
  identityOf,
  placeOf,
  quarantineLines,
  type QuarantineFailure,
  type QuarantineSummary,
  type RunOutcome,
} from './quarantine.js';
import { createQuarantineDecider } from './quarantine-decision.js';
import { isWrappedDryRun } from './run-verdict.js';
import { isResultStatus, outcomeOf } from './result-statuses.js';
import { createStatusCatalog } from './status-catalog.js';
import { groupsCiRun } from './source.js';
import {
  entryTotals,
  fanOutByCase,
  toReportEntry,
  type EntryTotals,
  type ReportEntryConversion,
  type TestResultInput,
} from './result.js';
import {
  caseUrlOf,
  clientOf,
  configSecrets,
  isOptionsObject,
  loggerOf,
  messageOf,
  newRunFieldsOf,
  OPTIONS_NOT_AN_OBJECT,
  runUrlOf,
  safeLogger,
  secretsOf,
  SNAP_ONLY,
  sourceFieldOf,
  type RuntimeOptions,
} from './runtime.js';
import { headerOf, writeResultsFile, type ResultsFileHeader } from './results-file.js';
import { policyClientOf } from './stability-policy.js';
import { ForkCredentialError } from './fork-credential.js';
import { toSingleLine, truncate } from './text.js';
import { uploadFactsOf, type UploadFacts, type UploadOptions } from './upload.js';

/** Options of {@link createReporter}: {@link ProbaraOptions} plus seams for adapters and tests. */
export interface ReporterOptions extends ProbaraOptions, RuntimeOptions {
  /**
   * Problems of the adapter's own settings (see `resolveBooleanSetting`). Each one turns reporting
   * off like a problem of core's own, after them; a disabled or unconfigured reporter stays quiet.
   */
  adapterProblems?: readonly string[] | undefined;
  /**
   * Write the results file at `resultsFile` itself, replacing the file there: for an adapter that
   * sends that very file and writes back what it could not send (`probara import results`).
   * Defaults to `false`: a file already there (another shard's, an earlier run's) is never touched,
   * and the results go to its first free sibling (`<name>-2.json`, ...).
   */
  replaceResultsFile?: boolean | undefined;
  /**
   * Look up the case of each failed test of the summary that was matched by its automation key, for
   * `caseDisplayId` and `url`: it reads the cases of the run once the results were sent. Defaults to
   * `false`: only a case that is known already is named. The credential of a fork cannot read them.
   */
  linkFailedTests?: boolean | undefined;
  /** What the adapter tells about its upload: the framework and its shard. */
  upload?: UploadOptions | undefined;
}

/** A result that recorded nothing, with what identifies its test. */
export interface UnmatchedResult {
  reason: UnmatchedReason;
  automationKey?: string;
  caseDisplayId?: string;
  title?: string;
}

/** What a reporter session did. */
export interface ReportSummary {
  /**
   * - `disabled`: reporting is off or not configured; nothing was sent.
   * - `empty`: no result to send; nothing was sent.
   * - `completed`: every report was recorded.
   * - `partial`: some reports were recorded, then one failed and the rest was not sent.
   * - `failed`: nothing was recorded (a configuration problem or a failed first report).
   */
  status: 'disabled' | 'empty' | 'completed' | 'partial' | 'failed';
  /**
   * The run the reports went into, once one answered. `url` is its page in Probara. `state` is the
   * last one known: a run found already closed or aborted by the deferred close keeps it.
   */
  run?: { ulid: string; displayId: string; state: 'open' | 'closed'; url: string };
  /** Results recorded in the run. */
  recorded: number;
  /** Cases the reports created. */
  created: number;
  /** Results the server matched to no case. */
  unmatched: UnmatchedResult[];
  /** Results `addResult` could not convert (adapter bugs); never sent. */
  invalid: number;
  /** Results left out by `statusFilter` (after `statusMapping`), one per case; never sent. */
  filtered: number;
  /**
   * Results linked to a case of a project that is neither `projectId` nor one of `projects`, one
   * per case; never sent (they would land in the wrong project).
   */
  dropped: number;
  /** Results that did not reach Probara: those of the failed report and of every later one. */
  notSent: number;
  /**
   * Configuration problems, failed reports, and a failed close after the uploads. Messages never
   * hold the token.
   */
  errors: ReportError[];
  /**
   * Files of recorded results: `uploaded` (committed to their result), `skipped` (never sent: no
   * source, missing, empty, too large, refused type, an image Probara refuses, beyond 20 per
   * result, or a result that was not recorded) and `failed` (a stage or commit request failed).
   * They never change `status`.
   */
  attachments: { uploaded: number; skipped: number; failed: number };
  /** Failed stage and commit requests. Messages never hold the token. */
  attachmentErrors: ReportError[];
  /**
   * What Probara skipped without failing a report, such as a case field it could not resolve
   * (`Unknown field "Sevrity" was skipped`): the `warnings` of every report, once each, prefixed
   * with the project when results may go to several; and why results kept their original status (a
   * slug the organization does not have, or a catalog that could not be read). Each is logged once,
   * as it arrives.
   */
  warnings: string[];
  /**
   * Every project results were sent to, the configured one first, then those of `projects` in
   * their order: its run and its counts. The fields above add them up (`run` is the configured
   * project's).
   */
  projects: ProjectReportSummary[];
  /**
   * The results file, when results were written to it: those that were not sent, or every result
   * when reporting is off. `path` is the file written: `resultsFile`, or its first free sibling
   * (`<name>-2.json`, ...) when a file was already there. `error` says why it could not be written
   * (`results` is then 0, and `path` is `resultsFile`).
   */
  resultsFile?: { path: string; results: number; error?: string };
  /**
   * The tests that failed in the end, of those Probara recorded: with the `outcome` of `complete`,
   * its `failures`; without it, those whose last result has a status that is a failure. A test linked to
   * several cases is there once per case.
   */
  failedTests: FailedTest[];
  /**
   * What quarantine decided, when `complete` was told of a run that failed. The exit code may be 0
   * only when its `status` is `excused`.
   */
  quarantine?: QuarantineSummary;
}

/** What a session did in one project (see {@link ReportSummary.projects}). */
export interface ProjectReportSummary {
  projectId: string;
  /** `completed`: every report was recorded; `partial`: a later one failed; `failed`: none was. */
  status: 'completed' | 'partial' | 'failed';
  /** The run of the project, once a report was recorded; `url` is its page in Probara. */
  run?: { ulid: string; displayId: string; state: 'open' | 'closed'; url: string };
  recorded: number;
  created: number;
  /** Results the server matched to no case; the summary's `unmatched` lists them. */
  unmatched: number;
  notSent: number;
  /** Failed reports and a failed close in this project. */
  errors: ReportError[];
  attachments: { uploaded: number; skipped: number; failed: number };
}

/** A failure in a {@link ReportSummary}. */
export interface ReportError {
  message: string;
  code?: string;
  status?: number;
  /**
   * With `status`: whether the answer is one that is retried (429, 5xx, a 409 with `Retry-After`
   * for a request still in flight) and the retries ran out. Such a request may still be recorded;
   * one that is not retryable (a 409 `conflict` of a closed run, a 404) was refused.
   */
  retryable?: boolean;
}

/** A reporting session of one test run. */
export interface ProbaraReporter {
  /** Whether results will be sent: `false` when reporting is off, unconfigured or misconfigured. */
  readonly enabled: boolean;
  /**
   * Whether `addResult` does anything with a result: it is sent (`enabled`), or written to the
   * results file (`resultsFile`) while reporting is off or cannot be used.
   */
  readonly acceptsResults: boolean;
  /** Queues one finished test. Never throws; an invalid result is counted and logged. */
  addResult(input: TestResultInput): void;
  /**
   * Sends what is left and waits for every report. Never rejects; returns the same promise. With
   * the `outcome` of a run that failed, the summary says whether quarantine excuses it: an adapter
   * changes its exit code only when `summary.quarantine?.status` is `excused`.
   */
  complete(outcome?: RunOutcome): Promise<ReportSummary>;
  /**
   * Once `complete()` settled: the results of `projectId` that did not reach Probara (its
   * `notSent`), as the adapter gave them, one per case, each with its own status, in order (what a
   * results file keeps), for an adapter that sends them again into another run. Empty before, for
   * a project that got every result, and when reporting is off. Never in the summary: they are the
   * adapter's own data, which may hold anything.
   */
  unsentResults(projectId: string): TestResultInput[];
}

type Label = Omit<UnmatchedResult, 'reason'>;

/** A file to upload with its result; `stepIndex` puts it on one of the result's steps. */
interface QueuedAttachment extends PreparedAttachment {
  readonly stepIndex?: number;
}

interface Pending {
  entry: ReportResultEntry;
  /** What the status of the entry means; settled with the catalog when it is not built in. */
  outcome: StatusOutcome;
  /** What the entry adds to the per-report totals. */
  totals: EntryTotals;
  label: Label;
  /** How the test is named in log lines. */
  description: string;
  /** The files of the result, then those of its steps in pre-order. */
  attachments: readonly QueuedAttachment[];
  /** The result of this case as the adapter gave it (its own status): what a results file keeps. */
  input: TestResultInput;
}

const MAX_EXAMPLES = 10;
const MAX_LOGGED_TITLE_LENGTH = 200;

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The test's title path for a log line, or a placeholder when the input is too broken to tell. */
function titleOf(input: unknown): string {
  try {
    const { identity, title } = input as TestResultInput;
    const text = toSingleLine(
      typeof title === 'string' && title.trim() !== '' ? title : identity.titlePath.join(' > '),
    );
    return text === '' ? 'an untitled test' : truncate(text, MAX_LOGGED_TITLE_LENGTH);
  } catch {
    return 'an unidentifiable test';
  }
}

/** {@link titleOf}, quoted when it is one. */
function describeInput(input: unknown): string {
  const title = titleOf(input);
  return title.startsWith('an un') ? title : `"${title}"`;
}

function labelOf(entry: ReportResultEntry): Label {
  return {
    ...(entry.automationKey === undefined ? {} : { automationKey: entry.automationKey }),
    ...(entry.caseDisplayId === undefined ? {} : { caseDisplayId: entry.caseDisplayId }),
    ...(entry.title === undefined ? {} : { title: entry.title }),
  };
}

function emptySummary(status: ReportSummary['status']): ReportSummary {
  return {
    status,
    recorded: 0,
    created: 0,
    unmatched: [],
    invalid: 0,
    filtered: 0,
    dropped: 0,
    notSent: 0,
    errors: [],
    attachments: { uploaded: 0, skipped: 0, failed: 0 },
    attachmentErrors: [],
    warnings: [],
    projects: [],
    failedTests: [],
  };
}

function errorOf(message: string, error: unknown): ReportError {
  return {
    message,
    ...(error instanceof ProbaraApiError
      ? { code: error.code, status: error.status, retryable: error.retryable }
      : {}),
  };
}

/**
 * The message of a failed report: for a 409 `ci_run_closed` (somebody closed or aborted the run the
 * jobs of a GitHub Actions workflow run share), why, and what to do.
 */
function reportFailureOf(error: unknown): string {
  const message = messageOf(error);
  if (!(error instanceof ProbaraApiError) || error.code !== 'ci_run_closed') return message;
  const { details } = error;
  const runUlid =
    typeof details === 'object' && details !== null && 'runUlid' in details
      ? (details as { runUlid?: unknown }).runUlid
      : undefined;
  const run = typeof runUlid === 'string' ? ` (${runUlid})` : '';
  return `${message.replace(/\.$/, '')}. Someone closed or aborted the run of this GitHub Actions run${run} in Probara or by its ULID, so it takes no more results: run the workflow again to report into a new run`;
}

/** A run of async tasks, at most `concurrency` at a time, in the order they were added. */
function createLimiter(concurrency: number): (task: () => Promise<void>) => Promise<void> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return (task) =>
    new Promise<void>((resolve) => {
      const start = () => {
        active += 1;
        task()
          .catch(() => undefined)
          .finally(() => {
            active -= 1;
            waiting.shift()?.();
            resolve();
          });
      };
      if (active < concurrency) start();
      else waiting.push(start);
    });
}

/** Whether a stage request was refused for the content of one of its files (422). */
function isRefusedContent(error: unknown): boolean {
  return error instanceof ProbaraApiError && error.status === 422;
}

/**
 * The fields of a staged ref a commit accepts, whatever else the server adds to it later, at
 * `position`, and on the step at `stepIndex` when there is one.
 */
function commitItemOf(
  ref: StagedAttachment,
  position: number,
  stepIndex: number | undefined,
): CommitAttachmentItem {
  const {
    ulid,
    objectKey,
    mime,
    byteSize,
    originalFilename,
    disposition,
    thumbKey,
    width,
    height,
  } = ref;
  return {
    ulid,
    objectKey,
    mime,
    byteSize,
    originalFilename,
    disposition,
    thumbKey,
    width,
    height,
    position,
    ...(stepIndex === undefined ? {} : { stepIndex }),
  };
}

/** Where a reporter that sends nothing writes every result: the results file and its settings. */
interface ResultsSink {
  path: string;
  header: () => ResultsFileHeader | Promise<ResultsFileHeader>;
  secrets: readonly string[];
  logger: Logger;
  /** `replaceResultsFile`: the file at `path` is replaced, rather than left for a sibling. */
  replace: boolean;
}

/**
 * Writes `results` with this session's settings to the results file, or to its first free sibling
 * when a file is already there (unless `replace`); logs and returns what happened, never throws.
 */
async function writeResults(
  sink: ResultsSink,
  results: readonly TestResultInput[],
  line: (count: number) => string,
  level: 'info' | 'warn',
): Promise<NonNullable<ReportSummary['resultsFile']>> {
  const { path, logger } = sink;
  try {
    const written = await writeResultsFile(path, await sink.header(), results, sink.secrets, {
      replace: sink.replace,
      warn: (message) => {
        logger.warn(redact(message, sink.secrets));
      },
    });
    const moved = written === path ? '' : ` (${path} already exists)`;
    logger[level](
      `${line(results.length)} ${written}${moved}: send them with probara import results ${written}`,
    );
    return { path: written, results: results.length };
  } catch (error) {
    const message = redact(messageOf(error), sink.secrets);
    logger.error(`Could not write the results file ${path}: ${message}`);
    return { path, results: 0, error: message };
  }
}

/**
 * A reporter that sends nothing: reporting is off, or its configuration cannot be used. With a
 * results file, it keeps every result and writes them all at the end.
 */
function inactiveReporter(summary: () => ReportSummary, sink?: ResultsSink): ProbaraReporter {
  let completion: Promise<ReportSummary> | undefined;
  const kept: TestResultInput[] = [];
  const finish = async (): Promise<ReportSummary> => {
    const done = summary();
    if (sink === undefined || kept.length === 0) return done;
    done.resultsFile = await writeResults(
      sink,
      kept,
      (count) => `Wrote ${plural(count, 'result', 'results')} to`,
      'info',
    );
    return done;
  };
  return {
    enabled: false,
    acceptsResults: sink !== undefined,
    addResult(input) {
      if (sink === undefined || completion !== undefined) return;
      if (typeof input === 'object' && (input as unknown) !== null) kept.push({ ...input });
    },
    complete() {
      completion ??= finish();
      return completion;
    },
    unsentResults: () => [],
  };
}

/** The absolute path of `resultsFile`, else of `PROBARA_RESULTS_FILE`, when either is set. */
function resultsFileOf(
  options: ReporterOptions,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const option: unknown = options.resultsFile;
  const path =
    typeof option === 'string' && option.trim() !== ''
      ? option.trim()
      : option === undefined
        ? env.PROBARA_RESULTS_FILE?.trim()
        : undefined;
  return path === undefined || path === '' ? undefined : resolve(path);
}

/** Stands in for the token and a missing project while settings are read for a results file. */
const PLACEHOLDER = 'PROBARA-RESULTS-FILE-PLACEHOLDER';

/**
 * The settings of a results file written while reporting is off or unusable: those of the
 * options, read as if reporting were on (never with the token), else only the project.
 */
async function fallbackHeader(options: ReporterOptions): Promise<ResultsFileHeader> {
  const env = options.env ?? process.env;
  const project =
    typeof options.projectId === 'string' && options.projectId.trim() !== ''
      ? options.projectId.trim()
      : env.PROBARA_PROJECT?.trim() || undefined;
  try {
    const probe = resolveConfig(
      { ...options, enabled: true, apiToken: PLACEHOLDER, projectId: project ?? PLACEHOLDER },
      env,
      options.now === undefined ? {} : { now: options.now },
    );
    if (probe.ok) {
      const facts = await uploadFactsOf(probe.config, {
        ...options.upload,
        git: options.git,
        now: options.now,
      });
      const header = headerOf(probe.config, new Map(), facts);
      if (project === undefined) delete header.project;
      return header;
    }
  } catch {
    // Malformed options: only the project is known.
  }
  return { version: 1, ...(project === undefined ? {} : { project }) };
}

/** The results file of a reporter that sends nothing, when one is set. */
function sinkOf(options: ReporterOptions, logger: Logger): ResultsSink | undefined {
  const env = options.env ?? process.env;
  const path = resultsFileOf(options, env);
  if (path === undefined) return undefined;
  return {
    path,
    header: () => fallbackHeader(options),
    secrets: secretsOf(options, env),
    logger,
    replace: options.replaceResultsFile === true,
  };
}

/**
 * Creates a reporting session. The configuration is resolved once (options, then `PROBARA_*`
 * variables, then defaults); without a token and a project the reporter is disabled and quiet.
 *
 * Results are sent in reports of `chunkSize` (500) into one run, strictly in order: the first report
 * creates the run (or reuses `run.ulid`), later ones reuse it, and only the last one closes it (when
 * `closeRun`). A report is sent sooner when the next result would take it over a per-report total of
 * the server (10000 result steps, 10000 case steps or 1000 case tags). After a report fails (the client already retried it), nothing more is sent and the
 * run is left open. Nothing here throws into the test framework.
 *
 * The attachments of each recorded result are uploaded after its report (stage, then commit),
 * `attachmentConcurrency` results at a time, without holding back the next report: while a report
 * is queued or in flight, no new upload request starts. Staging needs an open run, so once any
 * attachment was queued the last report leaves the run open, and the run is closed on its own after
 * every upload settled.
 */
export function createReporter(options: ReporterOptions = {}): ProbaraReporter {
  if (!isOptionsObject(options)) {
    const logger = safeLogger(createConsoleLogger({ debug: false }), secretsOf({}, process.env));
    return failedReporter([OPTIONS_NOT_AN_OBJECT], logger);
  }
  try {
    return startReporter(options);
  } catch (error) {
    // A malformed option (an adapter bug) must not break the test run either.
    const secrets = secretsOf(options, options.env ?? process.env);
    const logger = safeLogger(options.logger ?? createConsoleLogger({ debug: false }), secrets);
    return failedReporter(
      [redact(`the reporter could not start: ${messageOf(error)}`, secrets)],
      logger,
      sinkOf(options, logger),
    );
  }
}

/** A reporter that sends nothing because its configuration cannot be used; `problems` are logged. */
function failedReporter(
  problems: readonly string[],
  logger: Logger,
  sink?: ResultsSink,
): ProbaraReporter {
  for (const problem of problems) logger.error(`Probara reporting is off: ${problem}`);
  let ignored = 0;
  const reporter = inactiveReporter(
    () => ({
      ...emptySummary('failed'),
      notSent: ignored,
      errors: problems.map((message) => ({ message })),
    }),
    sink,
  );
  return {
    ...reporter,
    addResult(input) {
      ignored += 1;
      reporter.addResult(input);
    },
  };
}

/** The problems an adapter passed, ignoring what is not a string (untyped adapters). */
function adapterProblemsOf(options: ReporterOptions): string[] {
  const problems: unknown = options.adapterProblems;
  return Array.isArray(problems)
    ? problems.filter((problem): problem is string => typeof problem === 'string')
    : [];
}

function startReporter(options: ReporterOptions): ProbaraReporter {
  const env = options.env ?? process.env;
  const now = options.now;
  const resolution = resolveConfig(options, env, {
    forkReports: true,
    ...(now === undefined ? {} : { now }),
  });
  const logger = loggerOf(resolution, options, env);

  const snapOnly = (options as { [SNAP_ONLY]?: string })[SNAP_ONLY];
  if (snapOnly !== undefined) {
    const wrong = adapterProblemsOf(options).length > 0;
    logger[wrong ? 'error' : 'info'](snapOnly);
    const reporter = inactiveReporter(() => emptySummary('disabled'), sinkOf(options, logger));
    return { ...reporter, acceptsResults: true };
  }
  if (!resolution.ok && resolution.disabled) {
    logger.debug(resolution.reason);
    for (const warning of resolution.warnings) logger.debug(warning);
    return inactiveReporter(() => emptySummary('disabled'), sinkOf(options, logger));
  }

  let problems: string[];
  let config: ResolvedConfig | undefined;
  let client: ProbaraClient | undefined;
  if (resolution.ok) {
    for (const warning of resolution.warnings) logger.warn(warning);
    config = resolution.config;
    try {
      client = clientOf(config, options, logger);
      problems = [];
    } catch (error) {
      problems = [redact(messageOf(error), configSecrets(config))];
    }
  } else {
    for (const warning of resolution.warnings) logger.warn(warning);
    problems = resolution.problems;
  }
  const secrets = secretsOf(options, env);
  problems.push(...adapterProblemsOf(options).map((problem) => redact(problem, secrets)));

  if (config === undefined || client === undefined || problems.length > 0) {
    return failedReporter(problems, logger, sinkOf(options, logger));
  }

  return activeReporter(config, client, logger, options);
}

/**
 * The project a result linked to `caseDisplayId` goes to: the project of its case (`WEB-3` is
 * `WEB`) when that is the configured project or one of `projects`, else `undefined` (the result
 * is dropped). Without a case, or with a malformed id, it is the configured project, whose server
 * says why it refuses the id. For an adapter that prints what is sent.
 */
export function projectOfCase(
  caseDisplayId: string | undefined,
  config: Pick<ResolvedConfig, 'projectId' | 'projects'>,
): string | undefined {
  const code =
    caseDisplayId === undefined ? undefined : parseCaseDisplayId(caseDisplayId.trim())?.projectCode;
  if (code === undefined || code === config.projectId) return config.projectId;
  return config.projects.some((project) => project.projectId === code) ? code : undefined;
}

/**
 * What quarantine decides about `outcome`, without sending anything: the policy is read, and a
 * failure counts as recorded unless the configuration says it is not sent. For the dry run of a
 * command; logged like the decision of a reporter. `undefined` for a run that did not fail.
 */
export async function previewQuarantine(
  config: ResolvedConfig,
  outcome: RunOutcome,
  options: RuntimeOptions = {},
): Promise<QuarantineSummary | undefined> {
  const secrets = configSecrets(config);
  const logger = safeLogger(
    options.logger ?? createConsoleLogger({ debug: config.debug }),
    secrets,
  );
  const entriesOf = (input: TestResultInput): ReportResultEntry[] => {
    try {
      if (applyStatusRules(input.status, config, input).filtered) return [];
      return fanOutByCase(input).map(
        (copy) => toReportEntry(copy, { rootDir: config.rootDir }).entry,
      );
    } catch {
      return [];
    }
  };
  let refused = false;
  const decision = await createQuarantineDecider({
    config,
    policyClient: policyClientOf(config, options, logger),
    repository: async () => (await uploadFactsOf(config, { git: options.git })).upload.repository,
    entriesOf,
    titleOf,
    projectOf: (entry) => projectOfCase(entry.caseDisplayId, config),
    describeError: (error) => {
      refused ||= error instanceof ForkCredentialError;
      return redact(messageOf(error), secrets);
    },
  }).decide(outcome);
  if (decision !== undefined) logDecision(decision, logger, refused, outcome.logsExitCode);
  return decision;
}

/** Logs a decision; `refused` when the reason was already logged: a fork without a credential. */
function logDecision(
  quarantine: QuarantineSummary,
  logger: Logger,
  refused: boolean,
  logsExitCode: boolean | undefined,
): void {
  const level = refused
    ? 'debug'
    : quarantine.status === 'unavailable' || quarantine.reason !== undefined
      ? 'warn'
      : 'info';
  for (const line of quarantineLines(quarantine, logsExitCode)) logger[level](line);
}

/** The reports of one project: its run, its buffer and what it did. */
interface Session {
  readonly projectId: string;
  readonly closeRun: boolean;
  readonly createMissingCases: boolean;
  readonly suiteUlid: string | undefined;
  /** The name of the run, when the jobs of a GitHub Actions workflow run share it. */
  readonly ciRunName: string | undefined;
  run: ReportRequest['run'];
  buffer: Pending[];
  /** What the entries of `buffer` add up to toward the per-report totals. */
  bufferTotals: EntryTotals;
  reportsSent: number;
  reportsRecorded: number;
  /** After a failed report, nothing more is sent to this project. */
  failed: boolean;
  /** The results of the reports that were not sent, as given. */
  unsent: TestResultInput[];
  /** Whether any result came with an attachment to upload: the run is then closed on its own. */
  attachmentsQueued: boolean;
  readonly summary: ProjectReportSummary;
}

/** What only the last report of an upload carries. */
type LastReport = Pick<ReportUpload, 'originalExitCode' | 'exitCode'>;

/** An exit code as Probara takes it: a tool may exit with a signal or a negative number. */
function exitCodeOf(code: number): number {
  return Number.isInteger(code) ? code & 0xff || (code === 0 ? 0 : 1) : 1;
}

type AttachmentCount = keyof ReportSummary['attachments'];

function noTotals(): EntryTotals {
  return { resultSteps: 0, caseSteps: 0, caseTags: 0 };
}

/** Adds `added` to `totals`, and returns `totals`. */
function addTotals(totals: EntryTotals, added: EntryTotals): EntryTotals {
  totals.resultSteps += added.resultSteps;
  totals.caseSteps += added.caseSteps;
  totals.caseTags += added.caseTags;
  return totals;
}

/** Whether `added` would take `totals` over a per-report total of the server. */
function exceedsTotals(totals: EntryTotals, added: EntryTotals): boolean {
  return (
    totals.resultSteps + added.resultSteps > MAX_RESULT_STEPS_PER_REPORT ||
    totals.caseSteps + added.caseSteps > MAX_CASE_STEPS_PER_REPORT ||
    totals.caseTags + added.caseTags > MAX_CASE_TAGS_PER_REPORT
  );
}

function runInputOf(run: ResolvedRun): ReportRequest['run'] {
  return 'ulid' in run ? { ulid: run.ulid } : newRunFieldsOf(run);
}

function activeReporter(
  config: ResolvedConfig,
  client: ProbaraClient,
  logger: Logger,
  options: ReporterOptions,
): ProbaraReporter {
  const replaceResultsFile = options.replaceResultsFile === true;
  /** Under `probara run --dry-run`, quarantine decides as if the results had been recorded. */
  const dryRun = isWrappedDryRun(options.env ?? process.env);
  let shown = 0;
  const facts: Promise<UploadFacts> = uploadFactsOf(config, {
    ...options.upload,
    git: options.git,
    now: options.now,
    onError: (message) => {
      logger.debug(message);
    },
  });
  if (
    config.upload.ci &&
    config.sendSource &&
    config.source.ciRunId === undefined &&
    options.upload?.stored === undefined
  ) {
    logger.warn(
      'The CI gives no run id, so Probara cannot tell which results are of one CI run: set PROBARA_CI_RUN_ID to the same value in every job of the run',
    );
  }
  const repositoryRoot = findRepositoryRoot(config.rootDir) ?? config.rootDir;
  const ownersOf = readCodeowners(repositoryRoot, config.codeowners, (message) => {
    logger.warn(message);
  });
  /** The failures Probara recorded, and those of them recorded as quarantined, by identity. */
  const recordedFailures = new Set<string>();
  const recordedQuarantined = new Set<string>();
  /** Each test with a recorded failure: its last one, and whether its last result is that one. */
  const failedOnce = new Map<
    string,
    {
      projectId: string;
      title: string;
      line: number | undefined;
      entry: ReportResultEntry;
      ended: boolean;
    }
  >();
  const clean = (text: string) => redact(text, configSecrets(config));
  /** Whether Probara gave the job of a fork no credential, which was logged when it happened. */
  let refused = false;
  const { quarantinedIn, decide } = createQuarantineDecider({
    config,
    policyClient: policyClientOf(config, options, logger),
    repository: async () => (await facts).upload.repository,
    entriesOf: (input) => (convert(input) ?? []).map(({ conversion }) => conversion.entry),
    titleOf,
    projectOf: (entry) => projectOfCase(entry.caseDisplayId, config),
    describeError: (error) => {
      refused ||= error instanceof ForkCredentialError;
      return clean(messageOf(error));
    },
  });
  /** The statuses of the organization, read once, when a result asks for one that is not built in. */
  const lookUpStatus = createStatusCatalog(
    async () =>
      (await policyClientOf(config, options, logger).listResultStatuses(config.projectId)).items,
    (error) =>
      clean(
        `Could not read the result statuses of ${config.projectId}, so custom statuses are not sent, and their results keep their original status: ${messageOf(error)}`,
      ),
  );
  const summary = emptySummary('empty');
  const warned = new Set<string>();
  /** Whether results may go to other projects: log lines and errors then name the project. */
  const multi = config.projects.length > 0;
  const sessions = new Map<string, Session>();
  let chain: Promise<void> = Promise.resolve();
  let completion: Promise<ReportSummary> | undefined;
  let warnedLate = false;
  const uploads: Promise<void>[] = [];
  const limit = createLimiter(config.attachmentConcurrency);
  /** Reports queued or in flight; uploads start no request meanwhile (they share the rate limit). */
  let reportsPending = 0;
  let reportsSettled: Promise<void> = Promise.resolve();
  let releaseUploads: () => void = () => undefined;
  /** The results of every report that was not sent, in order: what a results file keeps. */
  const unsent: TestResultInput[] = [];

  /** Adds `text` to the warnings of the summary; `false` when it is there already. */
  function addWarning(text: string): boolean {
    if (summary.warnings.includes(text)) return false;
    summary.warnings.push(text);
    return true;
  }

  /**
   * `batch` with the statuses it is sent with: one the organization does not have, or a catalog that
   * cannot be read, leaves a result its original status, which `statusFilter` may leave out.
   */
  async function settleStatuses(batch: readonly Pending[]): Promise<Pending[]> {
    const settled: Pending[] = [];
    for (const pending of batch) {
      const { entry, input } = pending;
      if (isResultStatus(entry.status)) {
        settled.push(pending);
        continue;
      }
      const found = await lookUpStatus(entry.status);
      if ('problem' in found) {
        if (addWarning(found.problem)) logger.warn(found.problem);
        if (config.statusFilter.includes(input.status)) {
          summary.filtered += 1;
          continue;
        }
      }
      const sentAs =
        'problem' in found ? { status: input.status, outcome: outcomeOf(input.status) } : found;
      settled.push({
        ...pending,
        entry: entryOf(input, sentAs).entry,
        outcome: sentAs.outcome,
      });
    }
    return settled;
  }

  /** Marks the failures of `batch` that do not block because their test is quarantined. */
  async function markQuarantined(session: Session, batch: readonly Pending[]): Promise<void> {
    if (config.quarantine !== 'on') return;
    const failed = batch.filter(({ outcome }) => outcome === 'failure');
    if (failed.length === 0) return;
    const matcher = await quarantinedIn(session.projectId).catch(() => undefined);
    if (matcher === undefined) return;
    for (const { entry } of failed) if (matcher(entry) !== undefined) entry.quarantined = true;
  }

  /** Why an excused run must keep its exit code after all: a failure nobody can see in Probara. */
  function unrecorded(outcome: RunOutcome, ordered: readonly Session[]): string | undefined {
    if (!dryRun && (ordered.length === 0 || ordered.some((session) => session.failed))) {
      return 'the results did not reach Probara';
    }
    const missing = (inputs: readonly TestResultInput[], recorded: ReadonlySet<string>) =>
      inputs.find((input) => {
        const entries = (convert(input) ?? []).map(({ conversion }) => conversion.entry);
        return entries.length === 0 || entries.some((entry) => !recorded.has(identityOf(entry)));
      });
    const input =
      missing(outcome.failures, recordedQuarantined) ??
      missing(outcome.flakyNewTests ?? [], recordedFailures);
    return input === undefined
      ? undefined
      : `Probara did not record the failure of ${describeInput(input)}`;
  }

  function newSession(
    projectId: string,
    run: ResolvedRun,
    settings: Pick<Session, 'closeRun' | 'createMissingCases' | 'suiteUlid'>,
  ): Session {
    const session: Session = {
      projectId,
      ...settings,
      run: runInputOf(run),
      ciRunName: 'name' in run && groupsCiRun(config.source) ? run.name : undefined,
      buffer: [],
      bufferTotals: noTotals(),
      reportsSent: 0,
      reportsRecorded: 0,
      failed: false,
      unsent: [],
      attachmentsQueued: false,
      summary: {
        projectId,
        status: 'completed',
        recorded: 0,
        created: 0,
        unmatched: 0,
        notSent: 0,
        errors: [],
        attachments: { uploaded: 0, skipped: 0, failed: 0 },
      },
    };
    sessions.set(projectId, session);
    return session;
  }

  /**
   * The session of a project, started with its first result: the configured project, or one of
   * `projects`. Other projects have none: their results are dropped. Only the configured project
   * creates cases, and its suite belongs to it alone.
   */
  function sessionOf(projectId: string): Session | undefined {
    const existing = sessions.get(projectId);
    if (existing !== undefined) return existing;
    if (projectId === config.projectId) {
      return newSession(projectId, config.run, {
        // Probara ignores the close of a fork, whose credential only sends results.
        closeRun: config.closeRun && config.fork === undefined,
        createMissingCases: config.createMissingCases,
        suiteUlid: config.suiteUlid,
      });
    }
    const project = config.projects.find((candidate) => candidate.projectId === projectId);
    if (project === undefined) return undefined;
    return newSession(projectId, project.run, {
      closeRun: project.closeRun && config.fork === undefined,
      createMissingCases: false,
      suiteUlid: undefined,
    });
  }

  /** The sessions in summary order: the configured project, then `projects` in their order. */
  function orderedSessions(): Session[] {
    return [config.projectId, ...config.projects.map((project) => project.projectId)]
      .map((projectId) => sessions.get(projectId))
      .filter((session): session is Session => session !== undefined);
  }

  function countAttachments(session: Session, field: AttachmentCount, files: number): void {
    summary.attachments[field] += files;
    session.summary.attachments[field] += files;
  }

  function addError(session: Session, error: ReportError): void {
    session.summary.errors.push(error);
    summary.errors.push(
      multi ? { ...error, message: `${session.projectId}: ${error.message}` } : error,
    );
  }

  function record(session: Session, response: ReportResponse, batch: readonly Pending[]): void {
    summary.recorded += response.summary.recorded;
    summary.created += response.summary.created;
    session.summary.recorded += response.summary.recorded;
    session.summary.created += response.summary.created;
    const warnings: unknown = response.warnings;
    for (const warning of Array.isArray(warnings) ? warnings : []) {
      if (typeof warning !== 'string') continue;
      const text = clean(multi ? `${session.projectId}: ${warning}` : warning);
      if (addWarning(text)) logger.warn(`Probara warned: ${text}`);
    }
    const { ulid, displayId, state } = response.run;
    batch.forEach((pending, index) => {
      const outcome = response.results[index];
      if (outcome?.outcome === 'unmatched') {
        summary.unmatched.push({ reason: outcome.reason, ...pending.label });
        session.summary.unmatched += 1;
      }
      if (outcome?.outcome === 'recorded') {
        const { entry, input } = pending;
        const identity = identityOf(entry);
        if (pending.outcome === 'failure') {
          recordedFailures.add(identity);
          if (entry.quarantined === true) recordedQuarantined.add(identity);
          const { projectId } = session;
          failedOnce.set(identity, {
            projectId,
            title: titleOf(input),
            line: input.line,
            entry,
            ended: true,
          });
        } else {
          const failure = failedOnce.get(identity);
          if (failure !== undefined) failure.ended = false;
        }
      }
      if (pending.attachments.length === 0) return;
      if (outcome?.outcome === 'recorded') {
        const { resultUlid } = outcome;
        uploads.push(limit(() => uploadAttachments(session, ulid, resultUlid, pending)));
      } else {
        countAttachments(session, 'skipped', pending.attachments.length);
      }
    });
    const run = { ulid, displayId, state, url: runUrlOf(config, displayId, session.projectId) };
    session.summary.run = run;
    // The same object: a deferred close updates both.
    if (session.projectId === config.projectId) summary.run = run;
    session.run = { ulid };
  }

  function skipAttachment(
    session: Session,
    problem: AttachmentProblem,
    pending: Pending,
    name: string,
  ): void {
    countAttachments(session, 'skipped', 1);
    const detail = problem.detail === undefined ? '' : `, ${problem.detail}`;
    warnOnce(
      `Skipped an attachment: ${problem.reason}`,
      `${pending.description}, ${name}${detail}`,
    );
  }

  function attachmentFailed(
    session: Session,
    files: number,
    pending: Pending,
    error: unknown,
  ): void {
    countAttachments(session, 'failed', files);
    const message = clean(messageOf(error));
    summary.attachmentErrors.push(errorOf(message, error));
    logger.warn(
      `Could not attach ${plural(files, 'file', 'files')} to the result of ${pending.description}: ${message}`,
    );
  }

  /** Stages the files of one recorded result, then commits them at positions 0..n-1. Never rejects. */
  async function uploadAttachments(
    session: Session,
    runUlid: string,
    resultUlid: string,
    pending: Pending,
  ): Promise<void> {
    const loaded: AttachmentUpload[] = [];
    /** The step of each upload, if it has one: a refused request is retried file by file. */
    const steps = new Map<AttachmentUpload, number>();
    for (const attachment of pending.attachments) {
      const outcome = await loadAttachment(attachment);
      if ('upload' in outcome) {
        loaded.push(outcome.upload);
        if (attachment.stepIndex !== undefined) steps.set(outcome.upload, attachment.stepIndex);
      } else skipAttachment(session, outcome.skipped, pending, attachment.name);
    }
    // The cap counts files that can be uploaded, so a skipped one displaces no later file.
    const overLimit = Math.max(0, loaded.length - MAX_ATTACHMENTS_PER_RESULT);
    if (overLimit > 0) {
      loaded.length = MAX_ATTACHMENTS_PER_RESULT;
      countAttachments(session, 'skipped', overLimit);
      warnOnce(
        `Skipped the attachments beyond the first ${MAX_ATTACHMENTS_PER_RESULT} uploadable ones of a result`,
        `${pending.description}, ${overLimit} skipped`,
      );
    }
    const groups = groupStageRequests(loaded);
    const staged: { ref: StagedAttachment; stepIndex: number | undefined }[] = [];
    while (groups.length > 0) {
      const group = groups.shift() ?? [];
      try {
        await yieldToReports();
        const response = await client.stageResultAttachments(runUlid, resultUlid, group);
        // One staged ref per uploaded file, in upload order.
        response.attachments.forEach((ref, index) => {
          const upload = group[index];
          staged.push({ ref, stepIndex: upload === undefined ? undefined : steps.get(upload) });
        });
      } catch (error) {
        if (isRefusedContent(error)) {
          if (group.length === 1) {
            attachmentFailed(session, 1, pending, error);
          } else {
            // The first invalid part refuses the whole request: send each file on its own, in
            // order, so only the offending ones fail.
            logger.debug(
              `A stage request of ${plural(group.length, 'file', 'files')} for ${pending.description} was refused; retrying each file on its own`,
            );
            groups.unshift(...group.map((upload) => [upload]));
          }
          continue;
        }
        // The later requests would meet the same refusal (a closed run, a missing result...).
        const unsent = [group, ...groups].reduce((total, files) => total + files.length, 0);
        attachmentFailed(session, unsent, pending, error);
        break;
      }
    }
    if (staged.length === 0) return;
    try {
      await yieldToReports();
      // A fresh result has no attachment yet, so the staged refs are its whole list.
      await client.commitResultAttachments(
        runUlid,
        resultUlid,
        {
          attachments: staged.map(({ ref, stepIndex }, position) =>
            commitItemOf(ref, position, stepIndex),
          ),
        },
        { idempotencyKey: createIdempotencyKey() },
      );
      countAttachments(session, 'uploaded', staged.length);
    } catch (error) {
      attachmentFailed(session, staged.length, pending, error);
    }
  }

  function reportQueued(): void {
    if (reportsPending === 0) {
      reportsSettled = new Promise((resolve) => {
        releaseUploads = resolve;
      });
    }
    reportsPending += 1;
  }

  function reportSettled(): void {
    reportsPending -= 1;
    if (reportsPending === 0) releaseUploads();
  }

  /**
   * Resolves once no report is queued or in flight. Reports and uploads share the organization's
   * rate limit, and a report must not wait behind a burst of uploads, so every upload request waits
   * here first; requests already started are not interrupted.
   */
  async function yieldToReports(): Promise<void> {
    while (reportsPending > 0) await reportsSettled;
  }

  function notSent(session: Session, batch: readonly Pending[]): void {
    summary.notSent += batch.length;
    session.summary.notSent += batch.length;
    for (const pending of batch) {
      countAttachments(session, 'skipped', pending.attachments.length);
      unsent.push(pending.input);
      session.unsent.push(pending.input);
    }
  }

  async function send(
    session: Session,
    queued: readonly Pending[],
    last: LastReport | undefined,
  ): Promise<void> {
    if (session.failed) {
      notSent(session, queued);
      return;
    }
    const batch = await settleStatuses(queued);
    // Nothing is left to say, but for how a run that has results ended.
    if (batch.length === 0 && (last === undefined || session.reportsSent === 0)) return;
    session.reportsSent += 1;
    try {
      const [{ source, upload }] = await Promise.all([facts, markQuarantined(session, batch)]);
      const body: ReportRequest = {
        run: { ...session.run, ...sourceFieldOf(source) },
        upload: { ...upload, finished: last !== undefined, ...last },
        results: batch.map((pending) => pending.entry),
        options: {
          createMissingCases: session.createMissingCases,
          ...(session.suiteUlid === undefined ? {} : { suiteUlid: session.suiteUlid }),
          // With attachments, the run closes on its own once they are uploaded.
          close: last !== undefined && session.closeRun && !session.attachmentsQueued,
          // Every report assigns the failed results it records: each chunk carries the members.
          ...(config.assignFailedTo === undefined
            ? {}
            : { assignFailedTo: [...config.assignFailedTo] }),
        },
      };
      const response = await client.submitReport(session.projectId, body, {
        idempotencyKey: createIdempotencyKey(),
      });
      record(session, response, batch);
      session.reportsRecorded += 1;
    } catch (error) {
      session.failed = true;
      refused ||= error instanceof ForkCredentialError;
      notSent(session, batch);
      addError(session, errorOf(clean(reportFailureOf(error)), error));
    }
  }

  function enqueue(session: Session, batch: readonly Pending[], last?: LastReport): void {
    reportQueued();
    // `send` never rejects, so the chain never holds an unhandled rejection.
    chain = chain.then(() => send(session, batch, last)).then(reportSettled);
  }

  function warnOnce(message: string, title: string): void {
    if (warned.has(message)) {
      logger.debug(`${message} (${title})`);
      return;
    }
    warned.add(message);
    logger.warn(`${message} (first seen in ${title}; repeats are logged at debug)`);
  }

  /** The entry of `input`, which links at most one case, sent with the status `sentAs`. */
  function entryOf(
    input: TestResultInput,
    sentAs: { status: string; outcome?: StatusOutcome },
  ): ReportEntryConversion {
    const conversion = toReportEntry(input, {
      rootDir: config.rootDir,
      repositoryRoot,
      ownersOf,
      sentAs,
    });
    const { output } = conversion.entry;
    if (output !== undefined) conversion.entry.output = redact(output, configSecrets(config));
    return conversion;
  }

  /**
   * The entries of `input`, one per linked case (see {@link fanOutByCase}), or `undefined` (counted
   * once and logged) when it cannot be converted: the copies differ only in the case, so one invalid
   * copy makes them all invalid.
   */
  function convert(input: TestResultInput):
    | {
        copy: TestResultInput;
        conversion: ReportEntryConversion;
        filtered: boolean;
      }[]
    | undefined {
    try {
      const { status, filtered } = applyStatusRules(input.status, config, input);
      const warnings: string[] = [];
      return fanOutByCase({ ...input }, warnings).map((copy) => {
        const conversion = entryOf(copy, { status });
        conversion.warnings.unshift(...warnings);
        return { copy, conversion, filtered };
      });
    } catch (error) {
      summary.invalid += 1;
      logger.warn(`Skipped the invalid result of ${describeInput(input)}: ${messageOf(error)}`);
      return undefined;
    }
  }

  /**
   * The files of `input` to upload, then those of its steps with the index of their step (files
   * of a step that could not be sent go to the result); skipped ones are counted and logged.
   */
  function attachmentsOf(
    session: Session,
    input: TestResultInput,
    conversion: ReportEntryConversion,
    description: string,
  ): QueuedAttachment[] {
    if (!config.uploadAttachments) return [];
    const queued: QueuedAttachment[] = [];
    const groups = [{ attachments: input.attachments }, ...(conversion.stepAttachments ?? [])];
    for (const group of groups) {
      const { attachments, skipped } = prepareAttachments(group.attachments);
      for (const { reason, name } of skipped) {
        countAttachments(session, 'skipped', 1);
        warnOnce(`Skipped an attachment: ${reason}`, `${description}, ${name}`);
      }
      const stepIndex = 'stepIndex' in group ? group.stepIndex : undefined;
      for (const attachment of attachments) {
        queued.push(stepIndex === undefined ? attachment : { ...attachment, stepIndex });
      }
    }
    if (queued.length > 0) session.attachmentsQueued = true;
    return queued;
  }

  function addResult(input: TestResultInput): void {
    try {
      if (completion !== undefined) {
        if (!warnedLate) logger.warn('Ignored results added after complete()');
        warnedLate = true;
        return;
      }
      const conversions = convert(input);
      if (conversions === undefined) return;
      const description = describeInput(input);
      for (const { copy, conversion, filtered } of conversions) {
        if (filtered) {
          summary.filtered += 1;
          continue;
        }
        const { caseDisplayId } = conversion.entry;
        const projectId = projectOfCase(caseDisplayId, config);
        if (dryRun && projectId !== undefined) {
          shown += 1;
          recordedFailures.add(identityOf(conversion.entry));
          recordedQuarantined.add(identityOf(conversion.entry));
          continue;
        }
        const session = projectId === undefined ? undefined : sessionOf(projectId);
        if (session === undefined) {
          const other = parseCaseDisplayId(caseDisplayId ?? '')?.projectCode ?? '?';
          summary.dropped += 1;
          warnOnce(
            `Did not send the results linked to cases of ${other}: ${other} is neither the project (${config.projectId}) nor one of projects (PROBARA_PROJECTS)`,
            description,
          );
          continue;
        }
        for (const warning of conversion.warnings) warnOnce(warning, description);
        const totals = entryTotals(conversion.entry);
        // One entry never exceeds a total alone: its own limits are far below them.
        if (session.buffer.length > 0 && exceedsTotals(session.bufferTotals, totals)) {
          enqueue(session, session.buffer.splice(0));
          session.bufferTotals = noTotals();
        }
        const { status } = conversion.entry;
        session.buffer.push({
          entry: conversion.entry,
          outcome: outcomeOf(isResultStatus(status) ? status : copy.status),
          totals,
          label: labelOf(conversion.entry),
          description,
          attachments: attachmentsOf(session, copy, conversion, description),
          input: copy,
        });
        addTotals(session.bufferTotals, totals);
        if (session.buffer.length > config.chunkSize) {
          enqueue(session, session.buffer.splice(0, config.chunkSize));
          session.bufferTotals = session.buffer.reduce(
            (sum, pending) => addTotals(sum, pending.totals),
            noTotals(),
          );
        }
      }
    } catch {
      // `addResult` never throws into the test framework.
    }
  }

  function logUnmatched(): void {
    const byReason = new Map<UnmatchedReason, UnmatchedResult[]>();
    for (const result of summary.unmatched) {
      byReason.set(result.reason, [...(byReason.get(result.reason) ?? []), result]);
    }
    for (const [reason, results] of byReason) {
      const examples = results
        .slice(0, MAX_EXAMPLES)
        .map((result) => result.caseDisplayId ?? result.automationKey ?? result.title ?? '?');
      const more =
        results.length > MAX_EXAMPLES ? `, and ${results.length - MAX_EXAMPLES} more` : '';
      logger.warn(
        `${plural(results.length, 'result was', 'results were')} not recorded (${reason}): ${examples.join('; ')}${more}`,
      );
    }
  }

  /** Closes the run of `session` once every upload settled; a run closed meanwhile is fine. */
  async function closeAfterUploads(session: Session): Promise<void> {
    const current = session.summary.run;
    if (current === undefined) return;
    try {
      const { projectId, ciRunName } = session;
      const closed =
        ciRunName === undefined
          ? await client.closeRun(current.ulid, { idempotencyKey: createIdempotencyKey() })
          : await closeCiRun(client, { projectId, name: ciRunName, source: config.source });
      current.state = closed.state;
    } catch (error) {
      if (
        error instanceof ProbaraApiError &&
        error.status === 409 &&
        (error.code === 'conflict' || error.code === 'ci_run_closed') &&
        !error.retryable
      ) {
        // Closed or aborted meanwhile: Probara stores an aborted run as closed too.
        current.state = 'closed';
        logger.info(`The run ${current.displayId} was already closed or aborted`);
        return;
      }
      const message = clean(messageOf(error));
      addError(session, errorOf(message, error));
      logger.error(
        `Could not close the run ${current.displayId}: ${message}. It was left open: ${current.url}`,
      );
    }
  }

  function logAttachments(): void {
    const { uploaded, skipped, failed: failedFiles } = summary.attachments;
    if (uploaded + skipped + failedFiles === 0) return;
    const line = `Attached ${plural(uploaded, 'file', 'files')} to results (${skipped} skipped, ${failedFiles} failed)`;
    if (failedFiles > 0) logger.warn(line);
    else logger.info(line);
  }

  function logOutcome(ordered: readonly Session[]): void {
    if (dryRun) logger.info(`Dry run: ${plural(shown, 'result was', 'results were')} not sent`);
    for (const { projectId, summary: done } of ordered) {
      if (done.run === undefined) continue;
      const { displayId, state, url } = done.run;
      const where = multi ? `${displayId} of ${projectId}` : displayId;
      logger.info(
        `Recorded ${plural(done.recorded, 'result', 'results')} (${plural(done.created, 'new case', 'new cases')}, ${done.unmatched} unmatched) in ${where} (${state}): ${url}`,
      );
    }
    if (summary.filtered > 0) {
      logger.info(
        `Filtered out ${plural(summary.filtered, 'result', 'results')} by their status (statusFilter): not sent`,
      );
    }
    logUnmatched();
    logAttachments();
    for (const session of ordered) {
      if (!session.failed) continue;
      const { run, notSent: count, errors } = session.summary;
      const where =
        run === undefined
          ? 'No run was created or updated'
          : `The run ${run.displayId} was left open: ${run.url}`;
      const reasons = errors.map((error) => error.message).join('; ');
      const to = multi ? ` to ${session.projectId}` : '';
      logger[refused ? 'debug' : 'error'](
        `${plural(count, 'result was', 'results were')} not sent${to}: ${reasons}. ${where}`,
      );
    }
  }

  /**
   * Writes the results that were not sent to the results file, when one is set and there are any.
   * A results file already there is never touched: its results may be another run's.
   */
  async function writeUnsent(ordered: readonly Session[]): Promise<void> {
    const path = config.resultsFile;
    if (path === undefined || unsent.length === 0) return;
    // The runs that exist now: the results go back into them.
    const runs = new Map<string, string>();
    for (const session of ordered) {
      if (session.summary.run !== undefined) runs.set(session.projectId, session.summary.run.ulid);
    }
    summary.resultsFile = await writeResults(
      {
        path,
        header: async () => headerOf(config, runs, await facts),
        secrets: configSecrets(config),
        logger,
        replace: replaceResultsFile,
      },
      unsent,
      (count) => `Wrote the ${plural(count, 'result that was', 'results that were')} not sent to`,
      'warn',
    );
  }

  /**
   * Sends what is left. A run quarantine excuses first records its failures, and only then says how
   * it ended, in a last report of no results: until Probara has them, the exit code is not decided.
   */
  async function sendRest(
    ordered: readonly Session[],
    outcome: RunOutcome | undefined,
  ): Promise<void> {
    const decision = await decide(outcome);
    const excused = outcome !== undefined && decision?.status === 'excused';
    const exitCodes = (): LastReport =>
      decision === undefined
        ? { ...(outcome === undefined ? {} : { originalExitCode: 0, exitCode: 0 }) }
        : {
            originalExitCode: exitCodeOf(decision.originalExitCode),
            exitCode: exitCodeOf(decision.exitCode),
          };
    for (const session of ordered) {
      if (session.buffer.length > 0) {
        enqueue(session, session.buffer, excused ? undefined : exitCodes());
      }
      session.buffer = [];
      session.bufferTotals = noTotals();
    }
    await chain;
    if (decision === undefined) return;
    if (excused) {
      const reason = unrecorded(outcome, ordered);
      if (reason === undefined) {
        for (const session of ordered) enqueue(session, [], exitCodes());
        await chain;
      }
      const failure =
        reason ??
        (ordered.some((session) => session.failed)
          ? 'Probara did not record how the run ended'
          : undefined);
      if (failure !== undefined) {
        decision.status = 'blocked';
        decision.reason = failure;
        decision.exitCode = decision.originalExitCode;
        if (reason !== undefined) {
          for (const session of ordered) enqueue(session, [], exitCodes());
          await chain;
        }
      }
    }
    summary.quarantine = decision;
  }

  /** Lists the failed tests in the summary, each with its case when it can be known. */
  async function listFailedTests(outcome: RunOutcome | undefined): Promise<void> {
    const failures =
      outcome === undefined
        ? undefined
        : new Set(
            outcome.failures.flatMap((input) =>
              (convert(input) ?? []).map(({ conversion }) => identityOf(conversion.entry)),
            ),
          );
    const unnamed: QuarantineFailure[] = [];
    for (const [identity, { projectId, title, line, entry, ended }] of failedOnce) {
      if (!(failures?.has(identity) ?? ended)) continue;
      const { automationKey, caseDisplayId, error } = entry;
      const test: FailedTest = {
        title,
        ...placeOf(entry, line),
        ...(automationKey === undefined ? {} : { automationKey }),
        ...(caseDisplayId === undefined
          ? {}
          : { caseDisplayId, url: caseUrlOf(config, projectId, caseDisplayId) }),
        ...(error?.message === undefined ? {} : { error: error.message }),
        quarantined: entry.quarantined === true,
      };
      summary.failedTests.push(test);
      unnamed.push(test);
    }
    const { blocking = [], flakyNewTests = [] } = summary.quarantine ?? {};
    unnamed.push(...blocking, ...flakyNewTests);
    await nameCases(unnamed.filter((test) => test.caseDisplayId === undefined));
  }

  /** Names the case of each of `tests`, all of the configured project: a linked one has its own. */
  async function nameCases(tests: readonly QuarantineFailure[]): Promise<void> {
    if (tests.length === 0) return;
    const { projectId } = config;
    const matcher =
      config.quarantine === 'off'
        ? undefined
        : await quarantinedIn(projectId).catch(() => undefined);
    const nameBy = (caseOf: (key: string) => string | undefined): void => {
      for (const test of tests) {
        if (test.caseDisplayId !== undefined || test.automationKey === undefined) continue;
        const caseDisplayId = caseOf(test.automationKey);
        if (caseDisplayId === undefined) continue;
        test.caseDisplayId = caseDisplayId;
        test.url = caseUrlOf(config, projectId, caseDisplayId);
      }
    };
    if (matcher !== undefined) nameBy((key) => matcher.caseOf(key));
    const recorded = new Set([...failedOnce.values()].map(({ entry }) => entry.automationKey));
    const keys = new Set(
      tests.flatMap(({ caseDisplayId, automationKey }) =>
        caseDisplayId === undefined && automationKey !== undefined && recorded.has(automationKey)
          ? [automationKey]
          : [],
      ),
    );
    const run = sessions.get(projectId)?.summary.run;
    if (options.linkFailedTests !== true || keys.size === 0) return;
    if (run === undefined || config.fork !== undefined) return;
    try {
      const cases = await findRunCases(policyClientOf(config, options, logger), run.ulid, keys);
      nameBy((key) => cases.get(key));
    } catch (error) {
      logger.debug(`Could not read the cases of the failed tests: ${clean(messageOf(error))}`);
    }
  }

  function logQuarantine(outcome: RunOutcome | undefined): void {
    if (summary.quarantine === undefined) return;
    logDecision(summary.quarantine, logger, refused, outcome?.logsExitCode);
  }

  async function finish(outcome: RunOutcome | undefined): Promise<ReportSummary> {
    const ordered = orderedSessions();
    try {
      await sendRest(ordered, outcome);
      await listFailedTests(outcome);
      // Uploads are only added while reports are recorded, so the list is complete now.
      await Promise.all(uploads);
      for (const session of ordered) {
        const { attachmentsQueued, closeRun, failed, reportsRecorded } = session;
        if (attachmentsQueued && closeRun && !failed && reportsRecorded > 0) {
          await closeAfterUploads(session);
        }
      }
      for (const session of ordered) {
        session.summary.status =
          session.reportsRecorded === session.reportsSent
            ? 'completed'
            : session.reportsRecorded > 0
              ? 'partial'
              : 'failed';
      }
      const sent = ordered.reduce((total, session) => total + session.reportsSent, 0);
      const recorded = ordered.reduce((total, session) => total + session.reportsRecorded, 0);
      if (sent > 0) {
        summary.status = recorded === sent ? 'completed' : recorded > 0 ? 'partial' : 'failed';
      }
      summary.unmatched = summary.unmatched.map((result) => ({
        ...result,
        ...(result.automationKey === undefined
          ? {}
          : { automationKey: clean(result.automationKey) }),
        ...(result.title === undefined ? {} : { title: clean(result.title) }),
      }));
      summary.projects = ordered
        .filter((session) => session.reportsSent > 0)
        .map((session) => session.summary);
      logOutcome(ordered);
    } catch (error) {
      const recorded = ordered.some((session) => session.reportsRecorded > 0);
      summary.status = recorded ? 'partial' : 'failed';
      summary.errors.push({ message: clean(messageOf(error)) });
      // Entries that never made it into a report were not sent either.
      for (const session of ordered) {
        notSent(session, session.buffer);
        session.buffer = [];
      }
    }
    // Whatever failed above, the results that were not sent are kept (this never throws).
    await writeUnsent(ordered);
    logQuarantine(outcome);
    // Never leaves a git process behind, even when nothing was sent.
    await facts;
    return summary;
  }

  let finished = false;
  return {
    enabled: true,
    acceptsResults: true,
    addResult,
    complete(outcome) {
      completion ??= finish(outcome).then((done) => {
        finished = true;
        return done;
      });
      return completion;
    },
    unsentResults(projectId) {
      return finished ? [...(sessions.get(projectId)?.unsent ?? [])] : [];
    },
  };
}
