/**
 * The Jest reporter of a `@storybook/test-runner` run: it gives the workers a folder for their captures, and uploads them
 * to Probara Snap when the run ends. It never throws into Jest, so the exit code of the run is the one of the stories.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  logAdapterError,
  resolveAdapterSetup,
  resolveSnapSettings,
  snapCapturesOf,
  snapTestOf,
  splitCoreOptions,
  uploadSnapScreenshots,
  type ProbaraOptions,
  type RuntimeOptions,
  type SnapScreenshotInput,
} from '@probara/core';
import { CAPTURES_DIR_VARIABLE, readCaptures, type StoryRecord } from './captures-dir.js';
import { VERSION } from './version.js';

const NAME = '@probara/storybook/test-runner-reporter';

/** Options of the reporter: the ones of `@probara/core`, and the ones of a Probara Snap build. */
export interface ProbaraTestRunnerReporterOptions extends ProbaraOptions, RuntimeOptions {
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
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function screenshotsOf(
  { file, titlePath, attachments }: StoryRecord,
  rootDir: string,
): SnapScreenshotInput[] {
  const identity = { titlePath, ...(file === undefined ? {} : { file }) };
  const execution = { retry: 0, rootDir };
  const test = snapTestOf({ identity, status: 'passed' }, execution);
  return snapCapturesOf(attachments, test, execution);
}

export default class ProbaraTestRunnerReporter {
  private readonly config: JestConfig;
  private readonly options: ProbaraTestRunnerReporterOptions;
  private dir: string | undefined;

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

  async onRunComplete(): Promise<void> {
    const { dir } = this;
    if (dir === undefined) return;
    this.dir = undefined;
    try {
      await this.upload(readCaptures(dir));
    } catch (error) {
      this.logError(error);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private async upload(records: readonly StoryRecord[]): Promise<void> {
    const { snapBuildName, snapNonce, snapBaseBranch, snapPullRequest, ...rest } = this.options;
    const { core: given, warnings } = splitCoreOptions(rest, NAME);
    const { buildName, nonce, baseBranch, pullRequest, problems } = resolveSnapSettings(
      { snapBuildName, snapNonce, snapBaseBranch, snapPullRequest },
      given.env,
    );
    const rootDir = this.config.rootDir ?? process.cwd();
    const { core } = resolveAdapterSetup(given, {
      rootDir,
      clientName: `probara-storybook/${VERSION}`,
    });
    for (const warning of warnings) core.logger?.warn(warning);
    if (problems.length > 0) throw new TypeError(problems.join('; '));
    const { shard } = this.config;
    await uploadSnapScreenshots({
      ...core,
      sdk: { name: '@probara/storybook', version: VERSION },
      screenshots: records.flatMap((record) => screenshotsOf(record, rootDir)),
      ...(buildName === undefined ? {} : { buildName }),
      ...(nonce === undefined ? {} : { nonce }),
      baseBranch,
      pullRequest,
      ...(shard === undefined
        ? {}
        : { shard: { index: shard.shardIndex - 1, total: shard.shardCount } }),
    });
  }

  private logError(error: unknown): void {
    logAdapterError(
      `Could not send the screenshots of the stories: ${messageOf(error)}`,
      this.options,
    );
  }
}
