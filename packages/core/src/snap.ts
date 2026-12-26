/**
 * Probara Snap: sends the screenshots of one job as a shard of a build. Node only (it hashes with
 * `node:crypto` and reads files), so it is no part of `@probara/core/browser`.
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import type {
  CreateSnapBuildRequest,
  FinalizeSnapShardRequest,
  SnapBuild,
  SnapScreenshotEntry,
  SnapScreenshotTest,
} from './api.js';
import { envReader, type Env } from './ci.js';
import {
  resolveSnapBuildOptions,
  SNAP_BUILD_VARIABLES,
  type SnapBuildOptions,
  type SnapBuildOptionsResolution,
} from './snap-build-options.js';
import {
  asksForBranch,
  explainSnapRefusal,
  resolveSnapConnection,
  sendableSource,
  signInToSnap,
  snapForkNonce,
  snapSecretsOf,
} from './snap-credentials.js';
import { snapCommitDetails, snapParentCommits } from './snap-git.js';
import { saveSnaps } from './snap-folder.js';
import { snapProjectBranches } from './snap-project-settings.js';
import { snapNonceOf } from './snap-settings.js';
import { resolveSnapSource, type SnapSource, type SnapSourceOptions } from './snap-source.js';
import {
  integerOf,
  isFullCommit,
  MAX_SHARD_ITEMS,
  prepareSnaps,
  SnapProblem,
  textOf,
  toolOf,
} from './snap-contract.js';
import type { SnapTool } from './snap-options.js';
import type { SnapFacts } from './snap-transport.js';
import { createIdempotencyKey, ProbaraApiError, type ProbaraClient } from './client.js';
import type { ProbaraOptions, ResolvedConfig } from './config.js';
import { createConsoleLogger, redact, type Logger } from './logger.js';
import { VERSION } from './version.js';
import {
  clientOf,
  isOptionsObject,
  loggerOf,
  messageOf,
  OPTIONS_NOT_AN_OBJECT,
  safeLogger,
  secretsOf,
  type RuntimeOptions,
} from './runtime.js';

export { sha256Of } from './snap-contract.js';

/**
 * One screenshot to send: an image (PNG, JPEG, WebP, AVIF or GIF) in memory (`body`) or on disk (`path`), and what identifies it. An ARIA snapshot, a text
 * snapshot and the screenshot of a failure come the same way, told by their `kind`.
 */
export interface SnapScreenshotInput extends Omit<Partial<SnapFacts>, 'kind'> {
  /**
   * The name of the screenshot: with its test (its `automationKey` and `project`), browser, viewport and color mode, its
   * identity in a build.
   */
  name: string;
  /** `image` when unset. */
  kind?: 'image' | 'aria' | 'text' | 'failure';
  /** The bytes: an image, or the UTF-8 text of a snapshot. At most 50 MiB. */
  body?: Uint8Array | undefined;
  /** The file, read when `body` is not given. */
  path?: string | undefined;
  /** The test that took it. */
  test?: SnapScreenshotTest | undefined;
  /** Which repetition of the test took it (`--repeat-each`), from 0, the one whose screenshots are the test's. */
  repeat?: number;
  /** The Playwright trace of the attempt that took it: a ZIP file of at most 50 MiB. */
  trace?: string;
}

/**
 * Options of {@link uploadSnapScreenshots}. The connection falls back to the `PROBARA_*` variables
 * like a reporter's (`PROBARA_API_TOKEN`, `PROBARA_PROJECT`, `PROBARA_BASE_URL`). Without a token, a job of GitHub
 * Actions signs in with its identity (`id-token: write`), or as the running job of a pull request of a fork. The commit, the
 * branches and the pull request to their own variables, then to what the CI and git say (see
 * `resolveSnapSource`). A `source` with a branch or a full commit, the option of a reporter, names
 * them when `branch` and `commit` do not.
 */
export interface UploadSnapOptions
  extends
    Pick<
      ProbaraOptions,
      | 'enabled'
      | 'apiToken'
      | 'projectId'
      | 'baseUrl'
      | 'debug'
      | 'clientName'
      | 'timeoutMs'
      | 'maxRetries'
      | 'source'
    >,
    RuntimeOptions,
    SnapSourceOptions,
    SnapBuildOptions {
  screenshots: readonly SnapScreenshotInput[];
  /**
   * The build name, when one run uploads several builds. `PROBARA_SNAP_BUILD_NAME`, else Probara's
   * `default` when unset.
   */
  buildName?: string | undefined;
  /**
   * What the jobs of one CI run share, so they join one build; `PROBARA_SNAP_NONCE` when unset. Set
   * without a `shard`, the job joins the build of the nonce as with `parallel`, and the build waits
   * for `finalizeSnapBuildByNonce`. Not set, a sharded or parallel run takes what the CI gives (the
   * run id and attempt on GitHub Actions, else the provider's pipeline id), and any other run sends
   * none: it is a build of its own, complete at once.
   */
  nonce?: string | undefined;
  /**
   * The shard this job is of a run split in `total` jobs (`index` from 0). The shards join one
   * build by the nonce they share, which a sharded run therefore needs. Without it, the job is the
   * whole build.
   */
  shard?: { index: number; total: number } | undefined;
  /**
   * The job is one machine of a run split without a known total (Cypress `--parallel`, an
   * orchestrator that balances specs). It joins the build of the nonce, sent without a shard
   * total and even without screenshots, and the build is complete once
   * `finalizeSnapBuildByNonce` (`probara snap finalize`) says so. The nonce defaults to what the
   * CI gives, as for a sharded run. A `shard` of several jobs wins: its total completes the build.
   */
  parallel?: boolean | undefined;
  /** The Probara run the build belongs to, when the job reported one. */
  runUlid?: string | undefined;
  /** How the tests of this job went, shown with the build. */
  testReport?: SnapTestReport | undefined;
  /**
   * Answers what would be sent (`dryRun` of the summary) and sends nothing: no request to Probara
   * or to GitHub, no `git fetch`, and no token needed.
   */
  dryRun?: boolean | undefined;
  /**
   * Saves the screenshots in this folder, with what is said of each, instead of sending them: no token, no
   * commit and no request is needed. `probara snap upload` sends the folder. From `cwd` when relative.
   */
  output?: string | undefined;
  /**
   * The names of all the builds the run saves in `output`, one upload each: the others in the folder are told in the
   * log as what another run left.
   */
  outputBuildNames?: readonly (string | undefined)[] | undefined;
  /**
   * Without a configured connection the upload is `failed` instead of `disabled`. It stays `disabled` where
   * reporting was turned off.
   */
  required?: boolean | undefined;
  /** The Probara package that uploads the screenshots: `@probara/core` and its version when unset. */
  sdk?: SnapTool | undefined;
  /** Files uploaded at a time, from 1. Defaults to 4, also for a value that is no whole number. */
  concurrency?: number | undefined;
  /**
   * The git checkout whose history names the commits Probara picks the baseline among (see
   * `parentCommits`). Defaults to the current directory.
   */
  cwd?: string | undefined;
}

/** How the tests of a job went: their outcome, when they started (epoch milliseconds) and how long they took. */
export type SnapTestReport = NonNullable<FinalizeSnapShardRequest['testReport']>;

/** What {@link uploadSnapScreenshots} did. */
export interface SnapSummary {
  /**
   * - `uploaded`: the shard is finalized; `build.url` is the build's page. A shard of a sharded
   *   run is finalized without screenshots too, so its build does not wait for it.
   * - `empty`: no screenshot to send in a whole run without shards; nothing was sent.
   * - `skipped`: the build of a run without screenshots (`skipped`) was created and passed.
   * - `saved`: the screenshots are in `folder`; nothing was sent.
   * - `dry-run`: nothing was sent; `dryRun` holds what would be.
   * - `disabled`: reporting is off or not configured; nothing was sent.
   * - `failed`: a problem before any request, or a refused or failed request (`error`).
   */
  status: 'uploaded' | 'empty' | 'skipped' | 'saved' | 'dry-run' | 'disabled' | 'failed';
  build?: { ulid: string; number: number; url: string; jobStatus: SnapBuild['jobStatus'] };
  /** Screenshots recorded in the build. */
  screenshots: number;
  /** Files uploaded: the ones Probara did not hold yet; every one of a run that saves them. */
  files: number;
  /** Where the screenshots were `saved`. */
  folder?: string;
  /**
   * Why it failed. `code` is `snap_screenshot_limit_reached` when the shard does not fit in the
   * plan's monthly allowance. The message never holds the token.
   */
  error?: { message: string; code?: string; status?: number };
  /** The build and the screenshots of a `dry-run`, without the commits of its git history. */
  dryRun?: { build: CreateSnapBuildRequest; screenshots: SnapScreenshotEntry[] };
}

const DEFAULT_CONCURRENCY = 4;
const FAILURE = 'Could not send the Snap screenshots';

const DEFAULT_SDK: SnapTool = { name: '@probara/core', version: VERSION };
const MAX_COMMIT_TITLE_LENGTH = 500;
const MAX_COMMIT_AUTHOR_LENGTH = 255;
const TEST_REPORT_STATUSES: readonly unknown[] = ['passed', 'failed', 'timedout', 'interrupted'];

/** The report with only the times Probara takes; none without a known status. */
function testReportOf(report: SnapTestReport | undefined): SnapTestReport | undefined {
  if (report === undefined || !TEST_REPORT_STATUSES.includes(report.status)) return undefined;
  const startedAt = integerOf(Math.round(report.startedAt ?? NaN), 0);
  const durationMs = integerOf(Math.round(report.durationMs ?? NaN), 0);
  return {
    status: report.status,
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}

/** The digests a refused finalize says Probara does not hold (409 `conflict`, `details.missingFiles`). */
function missingFilesOf(error: unknown): string[] | undefined {
  if (!(error instanceof ProbaraApiError) || error.status !== 409 || error.code !== 'conflict') {
    return undefined;
  }
  const missing = (error.details as { missingFiles?: unknown } | null | undefined)?.missingFiles;
  if (!Array.isArray(missing) || missing.length === 0) return undefined;
  return missing.filter((digest): digest is string => typeof digest === 'string');
}

/** What the jobs of a build must agree on, by the field a refused join names. */
const SHARED_FIELDS: Readonly<Record<string, string>> = {
  commit: 'commit (PROBARA_COMMIT)',
  headCommit: 'head commit of the pull request',
  branch: 'branch (PROBARA_BRANCH)',
  baseBranch: 'base branch (PROBARA_SNAP_BASE_BRANCH)',
  pullRequestNumber: 'pull request (PROBARA_SNAP_PULL_REQUEST)',
  'shard.total': 'number of shards',
  mode: `mode (${SNAP_BUILD_VARIABLES.mode})`,
  subset: `subset (${SNAP_BUILD_VARIABLES.subset})`,
  skipped: `skip (${SNAP_BUILD_VARIABLES.skipped})`,
  referenceBranch: `reference branch (${SNAP_BUILD_VARIABLES.referenceBranch})`,
  referenceCommit: `reference commit (${SNAP_BUILD_VARIABLES.referenceCommit})`,
  mergeQueuePullRequestNumbers: `pull requests of the merge queue (${SNAP_BUILD_VARIABLES.mergeQueuePullRequests})`,
};

function shownValue(value: unknown): string {
  if (value === null) return 'none';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** A refused join in plain words, or `undefined` for any other failure. */
function joinProblemOf(error: unknown, nonce: string | undefined): string | undefined {
  if (!(error instanceof ProbaraApiError) || error.status !== 409 || error.code !== 'conflict') {
    return undefined;
  }
  const details = (error.details ?? {}) as Record<string, unknown>;
  const { field, stored, requested, jobStatus } = details;
  if (typeof field === 'string') {
    const values =
      stored === undefined || requested === undefined || Array.isArray(stored)
        ? ''
        : `: the first one sent ${shownValue(stored)} and this one ${shownValue(requested)}`;
    return `the jobs of this build do not agree on the ${SHARED_FIELDS[field] ?? field}${values}. Give every job the same value, or a build name of its own`;
  }
  return typeof jobStatus === 'string' && nonce !== undefined
    ? `the build of the nonce "${nonce}" is ${jobStatus} and takes no more screenshots: a new run, or a new attempt of one, needs a nonce of its own`
    : undefined;
}

/** Runs `task` over `items`, at most `concurrency` at a time; the first failure stops the rest. */
async function inParallel<T>(
  items: readonly T[],
  concurrency: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    while (failure === undefined && next < items.length) {
      const item = items[next] as T;
      next += 1;
      try {
        await task(item);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failure !== undefined) throw failure.error;
}

function failed(
  logger: Logger,
  message: string,
  counts = { screenshots: 0, files: 0 },
): SnapSummary {
  logger.error(`${FAILURE}: ${message}`);
  return { status: 'failed', ...counts, error: { message } };
}

/**
 * Sends the screenshots of one job to Probara Snap: creates the build of the commit (or joins the
 * one the other shards of the CI run created), uploads the files Probara does not hold yet (each
 * retried like any request, `concurrency` at a time), and finalizes the shard. When the finalize
 * answers that files are missing (one Probara held was swept meanwhile), it uploads those and
 * finalizes once more. It stops at the plan's monthly screenshot limit
 * (`snap_screenshot_limit_reached`) with what Probara says. The build's page is logged.
 *
 * Never rejects; failures are logged and returned in the summary.
 */
export async function uploadSnapScreenshots(options: UploadSnapOptions): Promise<SnapSummary> {
  if (!isOptionsObject(options)) {
    const logger = safeLogger(createConsoleLogger({ debug: false }), secretsOf({}, process.env));
    return failed(logger, OPTIONS_NOT_AN_OBJECT);
  }
  const counts = { screenshots: 0, files: 0 };
  const secrets = snapSecretsOf(options, options.env ?? process.env);
  try {
    return await upload(options, counts, secrets);
  } catch (thrown) {
    const error = explainSnapRefusal(thrown);
    const message = redact(messageOf(error), secrets);
    const logger = safeLogger(options.logger ?? createConsoleLogger({ debug: false }), secrets);
    logger.error(`${FAILURE}: ${message}`);
    return {
      status: 'failed',
      ...counts,
      error: {
        message,
        ...(error instanceof ProbaraApiError ? { code: error.code, status: error.status } : {}),
      },
    };
  }
}

/** The commit and the branch of the run source, for a reporter whose user set them there. */
function runSourceOf({ source }: UploadSnapOptions): SnapSourceOptions {
  if (source === undefined || source === false) return {};
  const { commit, branch } = source;
  return { branch, ...(isFullCommit(commit) ? { commit } : {}) };
}

function concurrencyOf(value: number | undefined): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : DEFAULT_CONCURRENCY;
}

/** The connection of an upload; a build is no run, so the runs and projects of a reporter do not apply. */
function connectionOf(options: UploadSnapOptions) {
  return {
    enabled: options.enabled,
    apiToken: options.apiToken,
    projectId: options.projectId,
    baseUrl: options.baseUrl,
    run: { ulids: {} },
    projects: [],
    source: false as const,
    debug: options.debug,
    clientName: options.clientName,
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
  };
}

/** How the job joins its build. */
interface Join {
  nonce: string | undefined;
  shard: UploadSnapOptions['shard'];
  /** The build waits for `finalizeSnapBuildByNonce`. */
  parallel: boolean;
}

/** The join of a build of a fork: always under a nonce of its run, its own when the job is the whole build. */
function forkJoinOf(join: Join, env: Env): Join {
  if (join.nonce !== undefined) return { ...join, nonce: snapForkNonce(join.nonce, env) };
  const attempt = envReader(env)('GITHUB_RUN_ATTEMPT') ?? '1';
  return {
    nonce: snapForkNonce(`${attempt}-${randomBytes(6).toString('hex')}`, env),
    shard: { index: 0, total: 1 },
    parallel: false,
  };
}

function joinOf(options: UploadSnapOptions, env: Env): Join & { problem?: string } {
  const { shard } = options;
  const sharded = shard !== undefined && shard.total > 1;
  const chosen = options.nonce ?? envReader(env)('PROBARA_SNAP_NONCE');
  const parallel =
    !sharded && (options.parallel === true || (chosen !== undefined && shard === undefined));
  // Only the shards of a run share the CI's nonce: two whole jobs of one CI run are two builds.
  const nonce = sharded || parallel ? snapNonceOf(chosen, env) : chosen;
  const join = { nonce, shard, parallel };
  if (nonce !== undefined || !(sharded || parallel)) return join;
  return {
    ...join,
    problem: parallel
      ? 'a run split across machines needs a nonce its machines share, and this CI gives none: set one (PROBARA_SNAP_NONCE in a reporter) to the same value on every machine'
      : 'a sharded run needs a nonce its shards share, and this CI gives none: set one (PROBARA_SNAP_NONCE in a reporter) to the same value in every shard',
  };
}

/**
 * The commits the baseline is looked for among. None for a build that is not compared with the git
 * history: a monitoring one and a skipped one. The settings of the project are read only when
 * neither the options nor the pull request name the branch.
 */
async function historyOf(
  source: Omit<SnapSource, 'pullRequestNumber'> & {
    commit: string;
    branch: string;
    pullRequestNumber: number | undefined;
  },
  build: SnapBuildOptionsResolution,
  {
    cwd,
    logger,
    read,
  }: { cwd: string; logger: Logger; read: () => ReturnType<typeof snapProjectBranches> },
): Promise<string[] | undefined> {
  if (build.mode === 'monitoring' || build.skipped === true) return undefined;
  const { commit, branch, defaultBranch, pullRequestNumber, testMerge } = source;
  const baseBranch = build.referenceBranch ?? source.baseBranch;
  const project =
    baseBranch === undefined && build.referenceCommit === undefined ? await read() : {};
  return await snapParentCommits({
    cwd,
    commit,
    branch,
    baseBranch,
    defaultBranch: project.chosen ?? defaultBranch,
    fallbackBranch: project.effective,
    from: build.referenceCommit,
    pullRequest: pullRequestNumber !== undefined,
    testMerge: baseBranch === source.baseBranch ? testMerge : undefined,
    logger,
  });
}

async function detailsOf(
  { commitDetails }: SnapSource,
  commit: string,
  cwd: string,
): Promise<CreateSnapBuildRequest['commitDetails']> {
  const found = commitDetails ?? (await snapCommitDetails(commit, cwd));
  const title = textOf(found?.title, MAX_COMMIT_TITLE_LENGTH);
  const authorName = textOf(found?.authorName, MAX_COMMIT_AUTHOR_LENGTH);
  return title === undefined || authorName === undefined ? undefined : { title, authorName };
}

/** The fields that were set: a field nobody named stays out of the request. */
function defined<T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

function connected(config: ResolvedConfig | undefined): ResolvedConfig {
  if (config === undefined) throw new SnapProblem('the connection to Probara is not configured');
  return config;
}

async function upload(
  options: UploadSnapOptions,
  counts: { screenshots: number; files: number },
  secrets: string[],
): Promise<SnapSummary> {
  const env = options.env ?? process.env;
  const chosen = resolveSnapBuildOptions(options, env);
  const skipped = chosen.skipped === true;
  const { resolution, login } = resolveSnapConnection(connectionOf(options), env);
  const fork = login === 'github-tokenless';
  const { problem, ...given } = joinOf(options, env);
  const waited =
    given.parallel ||
    skipped ||
    chosen.subset === true ||
    chosen.allowEmpty === true ||
    options.output !== undefined ||
    (given.shard !== undefined && given.shard.total > 1);
  const screenshots = (skipped ? [] : options.screenshots).map((screenshot) =>
    chosen.diff === undefined || screenshot.kind === 'aria' || screenshot.kind === 'text'
      ? screenshot
      : { ...screenshot, diff: screenshot.diff ?? chosen.diff },
  );
  if (screenshots.length === 0 && !waited) return { status: 'empty', ...counts };
  const logger = safeLogger(loggerOf(resolution, options, env), secrets);
  const dryRun = options.dryRun === true;
  const offline = dryRun || options.output !== undefined;
  const turnedOff = !resolution.ok && resolution.disabled && resolution.cause === 'disabled';
  if (!resolution.ok && (!offline || (turnedOff && !dryRun))) {
    if (!resolution.disabled) return failed(logger, resolution.problems.join('; '));
    if (options.required === true && !turnedOff) return failed(logger, resolution.reason);
    logger.debug(resolution.reason);
    return { status: 'disabled', ...counts };
  }
  const config = resolution.ok ? resolution.config : undefined;
  if (chosen.problems.length > 0) throw new SnapProblem(chosen.problems.join('; '));
  if (fork && chosen.mode === 'monitoring') {
    throw new SnapProblem('the pull request of a fork sends no monitoring build without a token');
  }
  const taken = screenshots.filter(({ kind }) => kind !== 'aria').length;
  if (taken > MAX_SHARD_ITEMS) {
    throw new SnapProblem(
      `a job sends at most ${MAX_SHARD_ITEMS} screenshots: this one took ${taken}`,
    );
  }
  const { entries, files } = await prepareSnaps(
    screenshots,
    toolOf(options.sdk) ?? DEFAULT_SDK,
    logger,
  );
  if (entries.length === 0 && !waited) return { status: 'empty', ...counts };

  const cwd = options.cwd ?? process.cwd();
  if (options.output !== undefined) {
    const folder = resolve(cwd, options.output);
    const { mode, subset, allowEmpty, referenceBranch, referenceCommit } = chosen;
    const read = envReader(env);
    const ofUpload = [
      options.pullRequest === undefined ||
      String(options.pullRequest) === read('PROBARA_SNAP_PULL_REQUEST')
        ? undefined
        : 'pull request',
      options.nonce === undefined || options.nonce === read('PROBARA_SNAP_NONCE')
        ? undefined
        : 'nonce',
    ].filter((name) => name !== undefined);
    if (ofUpload.length > 0) {
      logger.warn(
        `The ${ofUpload.join(' and the ')} ${ofUpload.length === 1 ? 'is' : 'are'} not saved with the screenshots, since they are of the run that sends them: give them to probara snap upload (--pull-request, PROBARA_SNAP_NONCE)`,
      );
    }
    counts.files = await saveSnaps(
      folder,
      { entries, files },
      defined({
        buildName: options.buildName ?? envReader(env)('PROBARA_SNAP_BUILD_NAME'),
        mode,
        subset,
        skipped: chosen.skipped,
        allowEmpty,
        baseBranch: options.baseBranch ?? read('PROBARA_SNAP_BASE_BRANCH'),
        referenceBranch,
        referenceCommit,
        testReport: testReportOf(options.testReport),
      }),
      {
        tool: toolOf(options.sdk) ?? DEFAULT_SDK,
        nonce: snapNonceOf(options.nonce, env),
        shard: options.shard,
        buildNames: options.outputBuildNames,
      },
      logger,
    );
    counts.screenshots = entries.length;
    logger.info(
      `Saved ${entries.length} ${entries.length === 1 ? 'screenshot' : 'screenshots'}: send them with probara snap upload ${options.output}`,
    );
    return { status: 'saved', ...counts, folder };
  }
  const runSource = runSourceOf(options);
  const named = await resolveSnapSource({
    commit: options.commit ?? runSource.commit,
    branch: options.branch ?? runSource.branch,
    baseBranch: options.baseBranch,
    pullRequest: options.pullRequest,
    env,
    cwd,
    findPullRequest: !dryRun,
    fetch: options.fetch,
    logger,
  });
  if (named.problems.length > 0) throw new SnapProblem(named.problems.join('; '));
  const { commit } = named;
  if (commit === undefined || !isFullCommit(commit)) {
    throw new SnapProblem('the commit must be a full SHA: set PROBARA_COMMIT');
  }
  const found = sendableSource(named, login, logger);
  const isAnswered = asksForBranch(login, env);
  if (found.branch === undefined && (dryRun || !isAnswered)) {
    const reason = isAnswered ? ', and a dry run asks nothing' : '';
    throw new SnapProblem(`the branch is not known${reason}: set PROBARA_BRANCH`);
  }
  if (problem !== undefined) throw new SnapProblem(problem);
  const { nonce, shard, parallel } = fork ? forkJoinOf(given, env) : given;
  // external: the token of a fork is for the head commit alone, and takes neither a merge commit nor a run.
  const builtCommit = fork ? undefined : named.builtCommit;
  const session = dryRun
    ? undefined
    : await signInToSnap({
        config: connected(config),
        login,
        build: {
          commit,
          builtCommit,
          ...found,
        },
        options,
        logger,
        secrets,
      });
  const { branch, pullRequestNumber } = session?.source ?? found;
  if (branch === undefined) throw new SnapProblem('the branch is not known: set PROBARA_BRANCH');
  const parentCommits =
    session === undefined
      ? undefined
      : await historyOf({ ...named, commit, branch, pullRequestNumber }, chosen, {
          cwd,
          logger,
          read: () => (fork ? Promise.resolve({}) : snapProjectBranches(session, options, logger)),
        });

  const name = options.buildName ?? envReader(env)('PROBARA_SNAP_BUILD_NAME');
  const body: CreateSnapBuildRequest = {
    ...defined({
      name,
      headCommit: builtCommit === undefined ? undefined : commit,
      commitDetails: await detailsOf(named, commit, cwd),
      baseBranch: named.baseBranch,
      pullRequestNumber,
      ciProvider: named.ciProvider,
      ciRunId: named.ciRunId,
      ciRunAttempt: named.ciRunAttempt,
      // A build without a nonce is finalized by its one shard; with one, by its shard total, or by
      // an explicit finalize when its machines send no total.
      ciNonce: nonce,
      shard: nonce === undefined || parallel || skipped ? undefined : shard,
      mode: chosen.mode,
      subset: chosen.subset,
      skipped: chosen.skipped,
      referenceBranch: chosen.referenceBranch,
      referenceCommit: chosen.referenceCommit,
      mergeQueuePullRequestNumbers: chosen.mergeQueuePullRequests ?? named.mergeQueuePullRequests,
      runUlid: fork ? undefined : options.runUlid,
      parentCommits,
    }),
    commit: builtCommit ?? commit,
    branch,
    files: [...files.keys()].map((sha256) => ({ sha256 })),
  };
  const sent = `${entries.length} ${entries.length === 1 ? 'screenshot' : 'screenshots'}`;
  if (session === undefined) {
    logger.info(
      `Dry run: ${sent} would go to the Snap build "${name ?? 'default'}" of ${commit} on ${branch}. Nothing was sent`,
    );
    return {
      status: 'dry-run',
      screenshots: entries.length,
      files: 0,
      dryRun: { build: body, screenshots: entries },
    };
  }

  const client: ProbaraClient = clientOf(session.config, options, logger, {
    apiToken: session.apiToken,
  });
  const { projectId } = session.config;
  const created = await client
    .createSnapBuild(projectId, body, { idempotencyKey: createIdempotencyKey() })
    .catch((error: unknown) => {
      const refusal = joinProblemOf(error, nonce);
      if (refusal === undefined || !(error instanceof ProbaraApiError)) throw error;
      const { status, code, details, retryable } = error;
      throw new ProbaraApiError(refusal, { status, code, details, retryable });
    });
  const { build, shardUlid } = created;
  if (shardUlid === null) {
    logger.info(`Skipped the Snap build #${build.number}: ${build.url}`);
    return { status: 'skipped', build: summaryOf(build), ...counts };
  }

  const uploadFiles = (digests: readonly string[]) =>
    inParallel(digests, concurrencyOf(options.concurrency), async (sha256) => {
      const content = await files.get(sha256)?.read();
      if (content === undefined) return;
      await client.uploadSnapFile(projectId, build.ulid, sha256, content);
      counts.files += 1;
    });
  const testReport = testReportOf(options.testReport);
  const finalize = () =>
    client.finalizeSnapShard(
      projectId,
      build.ulid,
      shardUlid,
      { screenshots: entries, ...defined({ testReport }) },
      { idempotencyKey: createIdempotencyKey() },
    );

  await uploadFiles(created.missingFiles);
  let finalized: SnapBuild;
  try {
    finalized = await finalize();
  } catch (error) {
    const missing = missingFilesOf(error);
    if (missing === undefined) throw error;
    logger.debug(`Probara no longer holds ${missing.length} of the files: uploading them again`);
    await uploadFiles(missing);
    finalized = await finalize();
  }

  counts.screenshots = entries.length;
  if (entries.length === 0 && parallel) {
    logger.debug(
      `Joined the Snap build #${finalized.number} without screenshots: ${finalized.url}`,
    );
  } else if (entries.length === 0 && shard !== undefined) {
    logger.debug(
      `Finalized the shard ${shard.index + 1} of ${shard.total} of the Snap build #${finalized.number} without screenshots: ${finalized.url}`,
    );
  } else if (entries.length === 0 && chosen.allowEmpty === true && !skipped) {
    logger.info(
      `Sent the Snap build #${finalized.number} without screenshots, in which every one of the baseline is removed: ${finalized.url}`,
    );
  }
  const fresh = `${counts.files} new ${counts.files === 1 ? 'file' : 'files'}`;
  if (entries.length > 0) {
    const waits = parallel ? ', which waits for "probara snap finalize"' : '';
    logger.info(
      `Sent ${sent} to the Snap build #${finalized.number} (${fresh})${waits}: ${finalized.url}`,
    );
  }
  return { status: 'uploaded', build: summaryOf(finalized), ...counts };
}

function summaryOf({ ulid, number, url, jobStatus }: SnapBuild): NonNullable<SnapSummary['build']> {
  return { ulid, number, url, jobStatus };
}
