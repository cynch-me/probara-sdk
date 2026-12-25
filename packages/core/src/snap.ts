/**
 * Probara Snap: sends the screenshots of one job as a shard of a build. Node only (it hashes with
 * `node:crypto` and reads files), so it is no part of `@probara/core/browser`.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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
import { snapCommitDetails, snapParentCommits } from './snap-git.js';
import { snapProjectBranches } from './snap-project-settings.js';
import { snapNonceOf } from './snap-settings.js';
import { resolveSnapSource, type SnapSource, type SnapSourceOptions } from './snap-source.js';
import { acceptedSnaps, reportLeftOutSnaps } from './snap-contract.js';
import type { SnapTool } from './snap-options.js';
import { snapPageUrl, type SnapFacts } from './snap-transport.js';
import { createIdempotencyKey, ProbaraApiError, type ProbaraClient } from './client.js';
import { resolveConfig, type ProbaraOptions, type ResolvedConfig } from './config.js';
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

/**
 * One screenshot to send: a PNG in memory (`body`) or on disk (`path`), and what identifies it. An ARIA snapshot, a text
 * snapshot and the screenshot of a failure come the same way, told by their `kind`.
 */
export interface SnapScreenshotInput extends Omit<Partial<SnapFacts>, 'kind'> {
  /** The name of the screenshot: with its test, browser, viewport and color mode, its identity in a build. */
  name: string;
  /** `image` when unset. */
  kind?: 'image' | 'aria' | 'text' | 'failure';
  /** The bytes: a PNG, or the text of a snapshot. */
  body?: Uint8Array | undefined;
  /** The file, read when `body` is not given. */
  path?: string | undefined;
  /** The test that took it. */
  test?: SnapScreenshotTest | undefined;
  /** Which repetition of the test took it (`--repeat-each`), from 0, the one whose screenshots are the test's. */
  repeat?: number;
  /** The Playwright trace of the attempt that took it, as a file. */
  trace?: string;
}

/**
 * Options of {@link uploadSnapScreenshots}. The connection falls back to the `PROBARA_*` variables
 * like a reporter's (`PROBARA_API_TOKEN`, `PROBARA_PROJECT`, `PROBARA_BASE_URL`); the commit, the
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
   * - `dry-run`: nothing was sent; `dryRun` holds what would be.
   * - `disabled`: reporting is off or not configured; nothing was sent.
   * - `failed`: a problem before any request, or a refused or failed request (`error`).
   */
  status: 'uploaded' | 'empty' | 'skipped' | 'dry-run' | 'disabled' | 'failed';
  build?: { ulid: string; number: number; url: string; jobStatus: SnapBuild['jobStatus'] };
  /** Screenshots recorded in the build. */
  screenshots: number;
  /** Files uploaded: the ones Probara did not hold yet. */
  files: number;
  /**
   * Why it failed. `code` is `snap_screenshot_limit_reached` when the shard does not fit in the
   * plan's monthly allowance. The message never holds the token.
   */
  error?: { message: string; code?: string; status?: number };
  /** The build and the screenshots of a `dry-run`, without the commits of its git history. */
  dryRun?: { build: CreateSnapBuildRequest; screenshots: SnapScreenshotEntry[] };
}

const DEFAULT_CONCURRENCY = 4;
const MAX_SCREENSHOTS_PER_SHARD = 5000;
const FULL_COMMIT = /^[0-9a-f]{40}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const FAILURE = 'Could not send the Snap screenshots';

const DEFAULT_SDK: SnapTool = { name: '@probara/core', version: VERSION };
const MAX_URL_LENGTH = 2048;
const MAX_BROWSER_VERSION_LENGTH = 64;
const MAX_TOOL_NAME_LENGTH = 128;
const MAX_TOOL_VERSION_LENGTH = 64;
const MAX_ANNOTATIONS = 20;
const MAX_ANNOTATION_TYPE_LENGTH = 128;
const MAX_ANNOTATION_DESCRIPTION_LENGTH = 2048;
const MAX_TAGS = 50;
const MAX_TAG_LENGTH = 128;
const MAX_BASE_NAMES = 10;
const MAX_BASE_NAME_LENGTH = 255;
const MAX_COMMIT_TITLE_LENGTH = 500;
const MAX_COMMIT_AUTHOR_LENGTH = 255;
const TEST_REPORT_STATUSES: readonly unknown[] = ['passed', 'failed', 'timedout', 'interrupted'];

/** `value` trimmed and cut to `max` characters, or `undefined` when it is no text or blank. */
function textOf(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, max).trim();
  return trimmed === '' ? undefined : trimmed;
}

function toolOf(tool: unknown): SnapTool | undefined {
  if (typeof tool !== 'object' || tool === null) return undefined;
  const { name, version } = tool as Record<string, unknown>;
  const kept = {
    name: textOf(name, MAX_TOOL_NAME_LENGTH),
    version: textOf(version, MAX_TOOL_VERSION_LENGTH),
  };
  return kept.name === undefined || kept.version === undefined
    ? undefined
    : { name: kept.name, version: kept.version };
}

function urlOf(url: unknown): string | undefined {
  const page = snapPageUrl(url);
  return page !== undefined && page.length <= MAX_URL_LENGTH ? page : undefined;
}

function integerOf(value: unknown, least: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= least ? value : undefined;
}

function annotationsOf(annotations: unknown): SnapScreenshotTest['annotations'] {
  if (!Array.isArray(annotations)) return undefined;
  const kept: NonNullable<SnapScreenshotTest['annotations']> = [];
  for (const annotation of annotations as unknown[]) {
    if (kept.length === MAX_ANNOTATIONS) break;
    if (typeof annotation !== 'object' || annotation === null) continue;
    const { type, description } = annotation as Record<string, unknown>;
    const name = textOf(type, MAX_ANNOTATION_TYPE_LENGTH);
    if (name === undefined) continue;
    kept.push({
      type: name,
      ...(typeof description === 'string'
        ? { description: description.slice(0, MAX_ANNOTATION_DESCRIPTION_LENGTH) }
        : {}),
    });
  }
  return kept.length === 0 ? undefined : kept;
}

function tagsOf(tags: unknown): string[] | undefined {
  if (!Array.isArray(tags)) return undefined;
  const kept = new Set<string>();
  for (const tag of tags as unknown[]) {
    if (kept.size === MAX_TAGS) break;
    const name = textOf(tag, MAX_TAG_LENGTH);
    if (name !== undefined) kept.add(name);
  }
  return kept.size === 0 ? undefined : [...kept];
}

/** The names to compare with, in order: one stays a text, as it was given. */
function baseNameOf(given: unknown): SnapScreenshotEntry['baseName'] {
  if (typeof given === 'string') return textOf(given, MAX_BASE_NAME_LENGTH);
  if (!Array.isArray(given)) return undefined;
  const names = (given as unknown[])
    .map((name) => textOf(name, MAX_BASE_NAME_LENGTH))
    .filter((name) => name !== undefined);
  return names.length === 0 ? undefined : [...new Set(names)].slice(0, MAX_BASE_NAMES);
}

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

/** The test of a screenshot with only what the Snap API accepts of its location, retries, annotations and tags. */
function testEntryOf(test: SnapScreenshotTest): SnapScreenshotTest {
  const { line, column, retries, annotations, tags, ...rest } = test;
  const kept = {
    line: integerOf(line, 1),
    column: integerOf(column, 1),
    retries: integerOf(retries, 0),
    annotations: annotationsOf(annotations),
    tags: tagsOf(tags),
  };
  return {
    ...rest,
    ...(kept.line === undefined ? {} : { line: kept.line }),
    ...(kept.column === undefined ? {} : { column: kept.column }),
    ...(kept.retries === undefined ? {} : { retries: kept.retries }),
    ...(kept.annotations === undefined ? {} : { annotations: kept.annotations }),
    ...(kept.tags === undefined ? {} : { tags: kept.tags }),
  };
}

/** The SHA-256 of `bytes` in lowercase hex: how the Snap API names a file. */
export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A problem found before any request: its message is the whole explanation. */
class SnapProblem extends Error {}

interface Prepared {
  entry: SnapScreenshotEntry;
  input: SnapScreenshotInput;
}

function isPng(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

async function bytesOf({ name, body, path }: SnapScreenshotInput): Promise<Uint8Array> {
  if (body !== undefined) return body;
  if (path === undefined) throw new SnapProblem(`the screenshot "${name}" has no body and no path`);
  try {
    return await readFile(path);
  } catch (error) {
    throw new SnapProblem(`could not read the screenshot "${name}": ${messageOf(error)}`);
  }
}

async function prepare(input: SnapScreenshotInput, uploader: SnapTool): Promise<Prepared> {
  const { name, browser, viewport, colorMode, threshold, test } = input;
  const bytes = await bytesOf(input);
  if (!isPng(bytes)) throw new SnapProblem(`the screenshot "${name}" is not a PNG`);
  const browserVersion = textOf(input.browserVersion, MAX_BROWSER_VERSION_LENGTH);
  const url = urlOf(input.url);
  const sdk = toolOf(input.sdk) ?? uploader;
  const automationLibrary = toolOf(input.automationLibrary);
  const baseName = baseNameOf(input.baseName);
  return {
    input,
    entry: {
      name,
      ...(baseName === undefined ? {} : { baseName }),
      sha256: sha256Of(bytes),
      ...(browser === undefined ? {} : { browser }),
      ...(viewport === undefined
        ? {}
        : { viewport: { width: viewport.width, height: viewport.height } }),
      ...(colorMode === undefined ? {} : { colorMode }),
      ...(threshold === undefined ? {} : { threshold }),
      ...(test === undefined ? {} : { test: testEntryOf(test) }),
      ...(browserVersion === undefined ? {} : { browserVersion }),
      ...(url === undefined ? {} : { url }),
      sdk,
      ...(automationLibrary === undefined ? {} : { automationLibrary }),
    },
  };
}

/**
 * What makes a screenshot one of its build: the test that took it (its automation key), its name,
 * browser, viewport and color mode.
 */
function identityOf({ name, browser, viewport, colorMode, test }: SnapScreenshotEntry): string {
  return JSON.stringify([
    test?.automationKey,
    name,
    browser,
    viewport?.width,
    viewport?.height,
    colorMode,
  ]);
}

function checkIdentities(prepared: readonly Prepared[]): void {
  const seen = new Set<string>();
  for (const { entry } of prepared) {
    const identity = identityOf(entry);
    if (seen.has(identity)) {
      throw new SnapProblem(
        `two screenshots of one test are named "${entry.name}" (same browser, viewport and color mode): a test holds one of each`,
      );
    }
    seen.add(identity);
  }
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
 * one the other shards of the CI run created), uploads the PNGs Probara does not hold yet (each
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
  const secrets = secretsOf(options, options.env ?? process.env);
  try {
    return await upload(options, counts);
  } catch (error) {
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
  return { branch, ...(FULL_COMMIT.test(commit?.toLowerCase() ?? '') ? { commit } : {}) };
}

/** The bytes of a prepared screenshot, read again so a run never holds all its files in memory. */
async function preparedBytesOf({ entry, input }: Prepared): Promise<Uint8Array> {
  const bytes = await bytesOf(input);
  if (input.body === undefined && sha256Of(bytes) !== entry.sha256) {
    throw new SnapProblem(`the file of the screenshot "${entry.name}" changed while it was sent`);
  }
  return bytes;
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
  source: SnapSource & { commit: string; branch: string },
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
): Promise<SnapSummary> {
  const env = options.env ?? process.env;
  const chosen = resolveSnapBuildOptions(options, env);
  const skipped = chosen.skipped === true;
  const { problem, ...join } = joinOf(options, env);
  const { nonce, shard, parallel } = join;
  const waited =
    parallel || skipped || chosen.subset === true || (shard !== undefined && shard.total > 1);
  const given = skipped ? [] : options.screenshots;
  const screenshots = acceptedSnaps(given);
  if (given.length === 0 && !waited) return { status: 'empty', ...counts };
  const resolution = resolveConfig(connectionOf(options), env);
  const logger = loggerOf(resolution, options, env);
  const dryRun = options.dryRun === true;
  if (!dryRun && !resolution.ok) {
    if (!resolution.disabled) return failed(logger, resolution.problems.join('; '));
    logger.debug(resolution.reason);
    return { status: 'disabled', ...counts };
  }
  const config = resolution.ok ? resolution.config : undefined;
  if (chosen.problems.length > 0) throw new SnapProblem(chosen.problems.join('; '));
  reportLeftOutSnaps(given, logger);
  if (screenshots.length === 0 && !waited) return { status: 'empty', ...counts };

  const cwd = options.cwd ?? process.cwd();
  const runSource = runSourceOf(options);
  const source = await resolveSnapSource({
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
  if (source.problems.length > 0) throw new SnapProblem(source.problems.join('; '));
  const { commit, branch } = source;
  if (commit === undefined || !FULL_COMMIT.test(commit)) {
    throw new SnapProblem('the commit must be a full 40-character SHA: set PROBARA_COMMIT');
  }
  if (branch === undefined) {
    throw new SnapProblem('the branch is not known: set PROBARA_BRANCH');
  }
  if (problem !== undefined) throw new SnapProblem(problem);
  if (screenshots.length > MAX_SCREENSHOTS_PER_SHARD) {
    throw new SnapProblem(
      `a job sends at most ${MAX_SCREENSHOTS_PER_SHARD} screenshots: this one took ${screenshots.length}`,
    );
  }
  const prepared: Prepared[] = [];
  const uploader = toolOf(options.sdk) ?? DEFAULT_SDK;
  for (const input of screenshots) prepared.push(await prepare(input, uploader));
  checkIdentities(prepared);
  const parentCommits = dryRun
    ? undefined
    : await historyOf({ ...source, commit, branch }, chosen, {
        cwd,
        logger,
        read: () => snapProjectBranches(connected(config), options, logger),
      });

  const preparedByDigest = new Map(prepared.map((one) => [one.entry.sha256, one]));
  const name = options.buildName ?? envReader(env)('PROBARA_SNAP_BUILD_NAME');
  const body: CreateSnapBuildRequest = {
    ...defined({
      name,
      headCommit: source.builtCommit === undefined ? undefined : commit,
      commitDetails: await detailsOf(source, commit, cwd),
      baseBranch: source.baseBranch,
      pullRequestNumber: source.pullRequestNumber,
      ciProvider: source.ciProvider,
      ciRunId: source.ciRunId,
      ciRunAttempt: source.ciRunAttempt,
      // A build without a nonce is finalized by its one shard; with one, by its shard total, or by
      // an explicit finalize when its machines send no total.
      ciNonce: nonce,
      shard: nonce === undefined || parallel || skipped ? undefined : shard,
      mode: chosen.mode,
      subset: chosen.subset,
      skipped: chosen.skipped,
      referenceBranch: chosen.referenceBranch,
      referenceCommit: chosen.referenceCommit,
      mergeQueuePullRequestNumbers: chosen.mergeQueuePullRequests ?? source.mergeQueuePullRequests,
      runUlid: options.runUlid,
      parentCommits,
    }),
    commit: source.builtCommit ?? commit,
    branch,
    files: [...preparedByDigest.keys()].map((sha256) => ({ sha256 })),
  };
  const sent = `${prepared.length} ${prepared.length === 1 ? 'screenshot' : 'screenshots'}`;
  if (dryRun) {
    logger.info(
      `Dry run: ${sent} would go to the Snap build "${name ?? 'default'}" of ${commit} on ${branch}. Nothing was sent`,
    );
    return {
      status: 'dry-run',
      screenshots: prepared.length,
      files: 0,
      dryRun: { build: body, screenshots: prepared.map(({ entry }) => entry) },
    };
  }

  const client: ProbaraClient = clientOf(connected(config), options, logger);
  const { projectId } = connected(config);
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
      const one = preparedByDigest.get(sha256);
      if (one === undefined) return;
      const bytes = await preparedBytesOf(one);
      const content = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
      await client.uploadSnapFile(projectId, build.ulid, sha256, content);
      counts.files += 1;
    });
  const testReport = testReportOf(options.testReport);
  const finalize = () =>
    client.finalizeSnapShard(
      projectId,
      build.ulid,
      shardUlid,
      { screenshots: prepared.map(({ entry }) => entry), ...defined({ testReport }) },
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

  counts.screenshots = prepared.length;
  if (prepared.length === 0 && parallel) {
    logger.debug(
      `Joined the Snap build #${finalized.number} without screenshots: ${finalized.url}`,
    );
  } else if (prepared.length === 0 && shard !== undefined) {
    logger.debug(
      `Finalized the shard ${shard.index + 1} of ${shard.total} of the Snap build #${finalized.number} without screenshots: ${finalized.url}`,
    );
  }
  const fresh = `${counts.files} new ${counts.files === 1 ? 'file' : 'files'}`;
  if (prepared.length > 0) {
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
