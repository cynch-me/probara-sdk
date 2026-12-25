/**
 * The Jest reporter of a `@storybook/test-runner` run: it gives the workers a folder for their captures, and uploads them
 * to Probara Snap when the run ends. It never throws into Jest, so the exit code of the run is the one of
 * the stories, unless `snapFailOnUploadFailure` was chosen.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  keepLastTaken,
  logAdapterError,
  resolveAdapterSetup,
  resolveSnapSettings,
  resolveSnapSubset,
  snapSetupOf,
  snapCapturesOf,
  snapTestOf,
  snapUploadSettings,
  splitCoreOptions,
  splitSnapOptions,
  uploadSnapScreenshots,
  type ProbaraOptions,
  type RuntimeOptions,
  type SnapAdapterOptions,
  type SnapScreenshotInput,
  type SnapTestReport,
  type SnapTestSelection,
} from '@probara/core';
import { CAPTURES_DIR_VARIABLE, readCaptures, type StoryRecord } from './captures-dir.js';
import { VERSION } from './version.js';

const NAME = '@probara/storybook/test-runner-reporter';

/** Options of the reporter: the ones of `@probara/core`, and the ones of a Probara Snap build. */
export interface ProbaraTestRunnerReporterOptions
  extends ProbaraOptions, RuntimeOptions, Omit<SnapAdapterOptions, 'snapDefaults'> {
  /** `PROBARA_SNAP_BUILD_NAME`: the name of the build, when one commit has several. */
  snapBuildName?: string | undefined;
  /** `PROBARA_SNAP_NONCE`: what the shards of one run share. Defaults to what the CI gives. */
  snapNonce?: string | undefined;
  /** `PROBARA_SNAP_BASE_BRANCH`: the branch the build is compared with. */
  snapBaseBranch?: string | undefined;
  /** `PROBARA_SNAP_PULL_REQUEST`: the number of the pull request, or `false` for none. */
  snapPullRequest?: number | false | undefined;
}

/** The part of Jest's global config the reporter reads. */
interface JestConfig {
  rootDir?: string;
  watch?: boolean;
  watchAll?: boolean;
  shard?: { shardIndex: number; shardCount: number };
  onlyChanged?: boolean;
  lastCommit?: boolean;
  changedSince?: string;
  onlyFailures?: boolean;
  findRelatedTests?: boolean;
  testNamePattern?: string;
}

/** The part of Jest's results the reporter reads. */
interface JestResults {
  success?: boolean;
  wasInterrupted?: boolean;
  /** Epoch milliseconds. */
  startTime?: number;
}

const VARYING = [
  'onlyChanged',
  'lastCommit',
  'changedSince',
  'onlyFailures',
  'findRelatedTests',
] as const;

function testSelectionOf(config: JestConfig): SnapTestSelection {
  const varying = VARYING.find((name) => Boolean(config[name]));
  return {
    ...(varying === undefined ? {} : { varying: `--${varying}` }),
    ...((config.testNamePattern ?? '') !== '' ? { fixed: '--testNamePattern' } : {}),
  };
}

function testReportOf(results: JestResults | undefined): SnapTestReport | undefined {
  if (results === undefined) return undefined;
  const { success, wasInterrupted, startTime } = results;
  return {
    status: wasInterrupted === true ? 'interrupted' : success === false ? 'failed' : 'passed',
    ...(startTime === undefined
      ? {}
      : { startedAt: startTime, durationMs: Date.now() - startTime }),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What the visits of the stories took: of a story visited again, each screenshot once, and each failure. */
function screenshotsOf(records: readonly StoryRecord[], rootDir: string): SnapScreenshotInput[] {
  const taken = new Map<string, SnapScreenshotInput[]>();
  for (const { id, retry, file, titlePath, attachments } of records) {
    const identity = { titlePath, ...(file === undefined ? {} : { file }) };
    const retries = records.filter((record) => record.id === id).length - 1;
    const execution = { retry, retries, rootDir };
    const test = snapTestOf({ identity, status: 'passed' }, execution);
    const latest = snapCapturesOf(attachments, test, execution);
    taken.set(id, keepLastTaken(taken.get(id) ?? [], latest));
  }
  return [...taken.values()].flat();
}

export default class ProbaraTestRunnerReporter {
  private readonly config: JestConfig;
  private readonly options: ProbaraTestRunnerReporterOptions;
  private dir: string | undefined;
  private lastError: Error | undefined;

  constructor(config: JestConfig = {}, options: ProbaraTestRunnerReporterOptions = {}) {
    this.config = config;
    this.options = options;
    // A run that watches belongs to no commit.
    process.env[CAPTURES_DIR_VARIABLE] = '';
    if (config.watch === true || config.watchAll === true) return;
    try {
      this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'probara-storybook-captures-')));
      process.env[CAPTURES_DIR_VARIABLE] = this.dir;
    } catch (error) {
      this.logError(error);
    }
  }

  async onRunComplete(_contexts?: unknown, results?: JestResults): Promise<void> {
    const { dir } = this;
    if (dir === undefined) return;
    this.dir = undefined;
    try {
      await this.upload(readCaptures(dir), testReportOf(results));
    } catch (error) {
      this.logError(error);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** What Jest asks once the run ended: an error fails it, whatever the stories did (`snapFailOnUploadFailure`). */
  getLastError(): Error | undefined {
    return this.lastError;
  }

  private async upload(
    records: readonly StoryRecord[],
    testReport: SnapTestReport | undefined,
  ): Promise<void> {
    const { snap, rest } = splitSnapOptions(this.options);
    const { core: given, warnings } = splitCoreOptions(rest, NAME);
    const settings = resolveSnapSettings(snap, given.env);
    const rootDir = this.config.rootDir ?? process.cwd();
    const { core, snapFailure } = resolveAdapterSetup(given, {
      rootDir,
      clientName: `probara-storybook/${VERSION}`,
      ...snapSetupOf(settings),
    });
    for (const warning of warnings) core.logger?.warn(warning);
    const takesPart = records.length > 0 || settings.snap || settings.skipped === true;
    const failure = snapFailure(undefined, takesPart);
    if (failure !== undefined) this.lastError = new Error(failure);
    if (settings.problems.length > 0) throw new TypeError(settings.problems.join('; '));
    const { shard } = this.config;
    const summary = await uploadSnapScreenshots({
      ...core,
      sdk: { name: '@probara/storybook', version: VERSION },
      screenshots: screenshotsOf(records, rootDir),
      ...snapUploadSettings(settings),
      subset: resolveSnapSubset(settings.subset, testSelectionOf(this.config), core.logger),
      testReport,
      ...(shard === undefined
        ? {}
        : { shard: { index: shard.shardIndex - 1, total: shard.shardCount } }),
    });
    const refused = snapFailure(summary, true);
    if (refused === undefined) return;
    core.logger?.error(refused);
    this.lastError = new Error(refused);
  }

  private logError(error: unknown): void {
    logAdapterError(
      `Could not send the screenshots of the stories: ${messageOf(error)}`,
      this.options,
    );
  }
}
