/**
 * The Probara Snap commands. `probara snap finalize` completes the build the machines of a Cypress
 * run joined by their nonce; `probara snap wait` waits until Probara compared a build; `probara snap
 * upload` sends a directory of images as a build, and `probara snap skip` one without
 * screenshots. The name and the nonce are resolved by core, as the reporters resolve them, so every
 * command names the build they sent.
 */
import { resolve } from 'node:path';
import {
  finalizeSnapBuildByNonce,
  resolveBooleanSetting,
  resolvePullRequestSetting,
  isFullCommit,
  resolveSnapBuildOptions,
  resolveSnapSettings,
  resolveSnapSource,
  snapFindsBranch,
  snapNonceOf,
  uploadSnapScreenshots,
  waitForSnapBuild,
  type Logger,
  type SavedSnapBuild,
  type SnapDiff,
  type SnapScreenshotInput,
  type SnapSummary,
  type SnapTestReport,
} from '@probara/core';
import { EXIT_CHANGES, EXIT_OK, EXIT_REPORTING_FAILED, EXIT_USAGE } from '../exit-codes.js';
import { stringOf, UsageError, type ParsedCommandLine } from '../options.js';
import type { CommandContext } from './context.js';
import { prepare, runtimeOf, settle } from './run.js';
import { screenshotsUnder, type SnapGroup } from './snap-files.js';
import { VERSION } from '../version.js';

const NONCE_MISSING =
  'The nonce is not set: pass --nonce or set PROBARA_SNAP_NONCE to the value the machines of the run sent (this CI names none)';
export const BUILD_UNKNOWN =
  'The build is not known: pass --build, --nonce or --commit (nothing here names a nonce or a commit)';
const IGNORE_VARIABLE = 'PROBARA_SNAP_IGNORE_UPLOAD_FAILURES';
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const COMMIT_UNKNOWN =
  'The commit is not known: set PROBARA_COMMIT to the full SHA of the commit the screenshots are of, or pass --commit';
const BRANCH_UNKNOWN =
  'The branch is not known: set PROBARA_BRANCH to the branch the screenshots are of, or pass --branch';

export function snapSettingsOf(parsed: ParsedCommandLine, env: CommandContext['io']['env']) {
  return resolveSnapSettings(
    {
      snapBuildName: stringOf(parsed.values, 'build-name'),
      snapNonce: stringOf(parsed.values, 'nonce'),
      snapBaseBranch: stringOf(parsed.values, 'base-branch'),
    },
    env,
  );
}

/** The ULID of `--build`, or `null` when it is none (already logged). */
export function buildUlidOf(
  parsed: ParsedCommandLine,
  { logger }: CommandContext,
): string | null | undefined {
  const ulid = stringOf(parsed.values, 'build')?.trim().toUpperCase();
  if (ulid === undefined || ULID.test(ulid)) return ulid;
  logger.error('--build must be the ULID of a build, such as 01J9Z3K4M5N6P7Q8R9S0T1V2W3');
  return null;
}

/** What a build is of, and what it is compared with, as core's upload takes them. */
interface BuildTarget {
  commit: string;
  /** Missing where the job signs in and Probara says it. */
  branch?: string;
  baseBranch?: string;
  pullRequest?: number | false;
  buildName?: string;
  nonce?: string;
  mode?: 'ci' | 'monitoring';
  subset?: boolean;
  diff?: SnapDiff;
  allowEmpty?: boolean;
  referenceBranch?: string;
  referenceCommit?: string;
}

/** The build the flags, their variables, the CI and git name, or `undefined` (already logged). */
async function targetOf(
  parsed: ParsedCommandLine,
  context: CommandContext,
): Promise<BuildTarget | undefined> {
  const { io, logger } = context;
  const { values } = parsed;
  const { buildName, nonce, baseBranch } = snapSettingsOf(parsed, io.env);
  const pullRequest = resolvePullRequestSetting(
    stringOf(values, 'pull-request'),
    '--pull-request',
    io.env,
  );
  const { problems, mode, subset, diff, allowEmpty, ...reference } = resolveSnapBuildOptions(
    {
      mode: values.get('mode'),
      subset: values.get('subset'),
      diff: values.get('diff'),
      allowEmpty: values.get('allow-empty'),
      referenceBranch: values.get('reference-branch'),
      referenceCommit: values.get('reference-commit'),
    },
    io.env,
    (name) => `--${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
  );
  const source = {
    ...runtimeOf(context),
    commit: stringOf(values, 'commit'),
    branch: stringOf(values, 'branch'),
    pullRequest: pullRequest.value,
    cwd: io.cwd,
  };
  const named = await resolveSnapSource(source);
  const { commit, branch } =
    named.branch === undefined && named.commit !== undefined && values.get('dry-run') !== true
      ? await resolveSnapSource({ ...source, findPullRequest: true })
      : named;
  const wrong = [pullRequest.problem, ...problems].filter((problem) => problem !== undefined);
  if (wrong.length > 0) {
    for (const problem of wrong) logger.error(problem);
    return undefined;
  }
  if (commit === undefined || !isFullCommit(commit)) {
    logger.error(COMMIT_UNKNOWN);
    return undefined;
  }
  if (branch === undefined && (values.get('dry-run') === true || !snapFindsBranch({}, io.env))) {
    logger.error(BRANCH_UNKNOWN);
    return undefined;
  }
  return {
    commit,
    ...(branch === undefined ? {} : { branch }),
    ...(baseBranch === undefined ? {} : { baseBranch }),
    ...(pullRequest.value === undefined ? {} : { pullRequest: pullRequest.value }),
    ...(buildName === undefined ? {} : { buildName }),
    ...(nonce === undefined ? {} : { nonce }),
    ...(mode === undefined ? {} : { mode }),
    ...(subset === undefined ? {} : { subset }),
    ...(diff === undefined ? {} : { diff }),
    ...(allowEmpty === undefined ? {} : { allowEmpty }),
    ...reference,
  };
}

/** Sends the build that says the run takes no screenshots. */
async function sendSkipped(
  target: BuildTarget,
  { options }: ReturnType<typeof prepare>,
  context: CommandContext,
): Promise<SnapSummary> {
  return uploadSnapScreenshots({
    ...options,
    ...runtimeOf(context),
    ...target,
    cwd: context.io.cwd,
    screenshots: [],
    skipped: true,
  });
}

export async function skipSnapCommand(
  parsed: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  const prepared = prepare('snap skip', parsed, context, clientName);
  const { setup, json } = prepared;
  for (const warning of setup.warnings) context.logger.debug(warning);
  const settled = settle(setup, context, json, 'no build was sent');
  if (!settled.ready) return settled.exitCode;
  const target = await targetOf(parsed, context);
  if (target === undefined) return EXIT_USAGE;
  const summary = await sendSkipped(target, prepared, context);
  if (json) context.output.json(summary);
  return summary.status === 'skipped' ? EXIT_OK : EXIT_REPORTING_FAILED;
}

export async function finalizeSnapCommand(
  parsed: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  const prepared = prepare('snap finalize', parsed, context, clientName);
  const { options, setup, json } = prepared;
  const { io, logger, output } = context;
  for (const warning of setup.warnings) logger.debug(warning);
  const settled = settle(setup, context, json, 'no build was finalized');
  if (!settled.ready) return settled.exitCode;
  const settings = snapSettingsOf(parsed, io.env);
  const nonce = snapNonceOf(settings.nonce, io.env);
  if (nonce === undefined) {
    logger.error(NONCE_MISSING);
    return EXIT_USAGE;
  }

  const skipsEmpty = parsed.values.get('skip-if-empty') === true;
  const target = skipsEmpty ? await targetOf(parsed, context) : undefined;
  if (skipsEmpty && target === undefined) return EXIT_USAGE;

  const refusals: string[] = [];
  const quiet: Logger = {
    debug: (message) => {
      logger.debug(message);
    },
    info: (message) => {
      logger.info(message);
    },
    warn: (message) => {
      logger.warn(message);
    },
    error: (message) => {
      refusals.push(message);
    },
  };
  const summary = await finalizeSnapBuildByNonce({
    ...options,
    ...runtimeOf(context),
    logger: quiet,
    nonce,
    ...(settings.buildName === undefined ? {} : { buildName: settings.buildName }),
  });
  if (target !== undefined && summary.error?.status === 404) {
    logger.info(`No job sent the build of the nonce "${nonce}": sending a skipped one`);
    const skipped = await sendSkipped(target, prepared, context);
    if (json) output.json(skipped);
    return skipped.status === 'skipped' ? EXIT_OK : EXIT_REPORTING_FAILED;
  }
  for (const refusal of refusals) logger.error(refusal);
  if (json) output.json(summary);
  return summary.status === 'finalized' ? EXIT_OK : EXIT_REPORTING_FAILED;
}

export async function waitSnapCommand(
  parsed: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  const { options, setup, json } = prepare('snap wait', parsed, context, clientName);
  const { io, logger, output } = context;
  for (const warning of setup.warnings) logger.debug(warning);
  const settled = settle(setup, context, json, 'no build was waited for');
  if (!settled.ready) return settled.exitCode;
  const settings = snapSettingsOf(parsed, io.env);
  const buildUlid = buildUlidOf(parsed, context);
  if (buildUlid === null) return EXIT_USAGE;
  const { commit } = await resolveSnapSource({
    commit: stringOf(parsed.values, 'commit'),
    env: io.env,
    cwd: io.cwd,
  });
  if (
    buildUlid === undefined &&
    snapNonceOf(settings.nonce, io.env) === undefined &&
    commit === undefined
  ) {
    logger.error(BUILD_UNKNOWN);
    return EXIT_USAGE;
  }
  const seconds = parsed.values.get('max-wait');

  const summary = await waitForSnapBuild({
    ...options,
    ...runtimeOf(context),
    ...(buildUlid === undefined ? {} : { buildUlid }),
    ...(settings.nonce === undefined ? {} : { nonce: settings.nonce }),
    ...(settings.buildName === undefined ? {} : { buildName: settings.buildName }),
    ...(commit === undefined ? {} : { commit }),
    ...(typeof seconds === 'number' ? { waitTimeoutMs: seconds * 1000 } : {}),
  });
  if (json) output.json(summary.build ?? { status: summary.status });
  if (summary.status === 'disabled') return EXIT_OK;
  if (summary.status !== 'complete') return EXIT_REPORTING_FAILED;
  return parsed.values.get('fail-on-changes') === true && summary.unacceptedChanges === true
    ? EXIT_CHANGES
    : EXIT_OK;
}

/** `--shard <index>/<total>`, from 1, as the shard of core (from 0). */
function shardOf(text: string | undefined): { index: number; total: number } | undefined {
  if (text === undefined) return undefined;
  const [, index, total] = /^(\d+)\/(\d+)$/.exec(text.trim()) ?? [];
  const shard = { index: Number(index) - 1, total: Number(total) };
  if (index === undefined || shard.index < 0 || shard.index >= shard.total) {
    throw new UsageError(
      '--shard takes <index>/<total>, from 1, such as 2/3',
      'probara snap upload',
    );
  }
  return shard;
}

/** `--viewport <width>x<height>`. */
function viewportOf(text: string | undefined): { width: number; height: number } | undefined {
  if (text === undefined) return undefined;
  const [, width, height] = /^(\d+)x(\d+)$/.exec(text.trim()) ?? [];
  const viewport = { width: Number(width), height: Number(height) };
  if (width === undefined || viewport.width < 1 || viewport.height < 1) {
    throw new UsageError(
      '--viewport takes <width>x<height> in pixels, such as 1280x720',
      'probara snap upload',
    );
  }
  return viewport;
}

/** What turns an upload that failed into exit 0: the flag or the variable that says so. */
function ignoresFailures(parsed: ParsedCommandLine, { io }: CommandContext): string | undefined {
  const flag = parsed.values.get('ignore-upload-failures');
  const { value, problem } = resolveBooleanSetting(
    flag,
    '--ignore-upload-failures',
    IGNORE_VARIABLE,
    io.env,
  );
  if (problem !== undefined) throw new UsageError(problem, 'probara snap upload');
  if (value !== true) return undefined;
  return flag === undefined ? IGNORE_VARIABLE : '--ignore-upload-failures';
}

/** Whether a build without screenshots is sent: the flag or its variable. */
function allowsEmpty(parsed: ParsedCommandLine, { io }: CommandContext): boolean {
  const { value, problem } = resolveBooleanSetting(
    parsed.values.get('allow-empty'),
    '--allow-empty',
    'PROBARA_SNAP_ALLOW_EMPTY',
    io.env,
  );
  if (problem !== undefined) throw new UsageError(problem, 'probara snap upload');
  return value === true;
}

const STATUSES: readonly SnapTestReport['status'][] = [
  'passed',
  'interrupted',
  'timedout',
  'failed',
];

/** How the runs of one build went together: the worst outcome, from the first start, as long as all of them. */
function testReportOf(saved: readonly SavedSnapBuild[]): SnapTestReport | undefined {
  const reports = saved.flatMap(({ testReport }) => (testReport === undefined ? [] : [testReport]));
  if (reports.length === 0) return undefined;
  const status = STATUSES[Math.max(...reports.map((report) => STATUSES.indexOf(report.status)))];
  const starts = reports.flatMap(({ startedAt }) => startedAt ?? []);
  const durations = reports.flatMap(({ durationMs }) => durationMs ?? []);
  return status === undefined
    ? undefined
    : {
        status,
        ...(starts.length === 0 ? {} : { startedAt: Math.min(...starts) }),
        ...(durations.length === 0
          ? {}
          : { durationMs: durations.reduce((sum, duration) => sum + duration, 0) }),
      };
}

/** The options of the build of a group: the ones of the runs that saved it, where the command says none. */
function savedOptionsOf({ saved, screenshots }: SnapGroup, target: BuildTarget) {
  const first = <Name extends keyof SavedSnapBuild>(name: Name) =>
    saved.find((build) => build[name] !== undefined)?.[name];
  const baseBranch = first('baseBranch');
  const reference = saved.find(
    (build) => build.referenceBranch !== undefined || build.referenceCommit !== undefined,
  );
  const comparesItself =
    target.referenceBranch !== undefined || target.referenceCommit !== undefined;
  const mode = first('mode');
  const testReport = testReportOf(saved);
  const skipped = saved.length > 0 && saved.every((build) => build.skipped === true);
  return {
    ...(mode === undefined ? {} : { mode }),
    ...(saved.some(({ subset }) => subset) ? { subset: true } : {}),
    ...(saved.some(({ allowEmpty }) => allowEmpty) ? { allowEmpty: true } : {}),
    ...(screenshots.length === 0 && skipped ? { skipped: true } : {}),
    ...(testReport === undefined ? {} : { testReport }),
    ...(baseBranch === undefined ? {} : { baseBranch }),
    ...(reference === undefined || comparesItself
      ? {}
      : { referenceBranch: reference.referenceBranch, referenceCommit: reference.referenceCommit }),
  };
}

/** The screenshots of every directory, one group for each build. */
async function groupsOf(
  parsed: ParsedCommandLine,
  context: CommandContext,
  described: Partial<SnapScreenshotInput>,
): Promise<Map<string | undefined, SnapGroup & { directories: string[] }>> {
  const allowEmpty = allowsEmpty(parsed, context);
  const chosen = stringOf(parsed.values, 'build-name');
  const { buildName: fallback } = snapSettingsOf(parsed, context.io.env);
  const groups = new Map<string | undefined, SnapGroup & { directories: string[] }>();
  for (const shown of parsed.positionals) {
    const directory = { root: resolve(context.io.cwd, shown), shown, allowEmpty };
    const found = await screenshotsUnder(parsed, directory, described, context);
    for (const [saved, { screenshots, saved: builds, sources }] of found) {
      const name = chosen ?? saved ?? fallback;
      const group = groups.get(name) ?? {
        screenshots: [],
        saved: [],
        sources: [],
        directories: [],
      };
      group.directories.push(shown);
      group.screenshots.push(...screenshots);
      group.saved.push(...builds);
      group.sources.push(...sources);
      groups.set(name, group);
    }
  }
  return groups;
}

export async function uploadSnapCommand(
  parsed: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  if (parsed.positionals.length === 0) {
    throw new UsageError('The directory of the screenshots is missing', 'probara snap upload');
  }
  const { values } = parsed;
  const dryRun = values.get('dry-run') === true;
  const { options, setup, json } = prepare(
    'snap upload',
    { values, positionals: [] },
    context,
    clientName,
    { dryRun },
  );
  const { io, logger, output } = context;
  const shard = shardOf(stringOf(values, 'shard'));
  const viewport = viewportOf(stringOf(values, 'viewport'));
  const browser = stringOf(values, 'browser');
  const colorMode = stringOf(values, 'color-mode') as SnapScreenshotInput['colorMode'];
  const ignored = ignoresFailures(parsed, context);
  const groups = await groupsOf(parsed, context, {
    ...(browser === undefined ? {} : { browser }),
    ...(viewport === undefined ? {} : { viewport }),
    ...(colorMode === undefined ? {} : { colorMode }),
  });
  for (const warning of setup.warnings) logger.debug(warning);
  const settled = settle(setup, context, json, 'no screenshot was sent');
  if (!settled.ready) return settled.exitCode;
  const target = await targetOf(parsed, context);
  if (target === undefined) return EXIT_USAGE;
  const { run } = settled.setup.config;

  const summaries: SnapSummary[] = [];
  for (const [buildName, group] of groups) {
    if (group.sources.length > 0) {
      logger.info(
        `Sending the Snap build "${buildName ?? 'default'}": ${group.sources.join(', ')}`,
      );
    }
    const summary = await uploadSnapScreenshots({
      ...options,
      ...runtimeOf(context),
      ...savedOptionsOf(group, target),
      ...target,
      ...(buildName === undefined ? {} : { buildName }),
      sdk: { name: '@probara/cli', version: VERSION },
      screenshots: group.screenshots,
      cwd: io.cwd,
      ...(shard === undefined ? {} : { shard }),
      ...(values.get('parallel') === true ? { parallel: true } : {}),
      ...('ulid' in run ? { runUlid: run.ulid } : {}),
      ...(dryRun ? { dryRun } : {}),
    });
    summaries.push(summary);
    if (summary.status === 'empty') {
      logger.info(`${group.directories.join(', ')} holds no screenshot: nothing was sent`);
    }
  }
  const [only] = summaries;
  if (json) output.json(summaries.length === 1 ? only : { builds: summaries });
  else {
    const listed = summaries.flatMap(({ dryRun: planned }) => planned?.screenshots ?? []);
    for (const { name } of listed) output.line(name);
  }
  if (summaries.every(({ status }) => status !== 'failed')) return EXIT_OK;
  if (ignored === undefined || dryRun) return EXIT_REPORTING_FAILED;
  logger.warn(`The failure is ignored (${ignored}): exit 0`);
  return EXIT_OK;
}
