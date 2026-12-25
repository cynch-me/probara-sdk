/**
 * The default base branch the Snap settings of a project name, for the builds of a run whose CI and
 * options name none. A project without them, or a Probara that does not answer, costs the build
 * nothing: the repository names its own default branch.
 */
import type { SnapSettingsResponse } from './api.js';
import type { Logger } from './logger.js';
import { clientOf, messageOf, type RuntimeOptions } from './runtime.js';
import type { SnapSession } from './snap-credentials.js';

/** What the Snap settings of a project say of the branch its builds are compared with. */
export interface SnapProjectBranches {
  /** The branch somebody set. */
  chosen?: string;
  /** The branch Probara takes without one. */
  effective?: string;
}

const reads = new Map<string, Promise<SnapProjectBranches>>();

function branchesOf({ defaultBaseBranch, effective }: SnapSettingsResponse): SnapProjectBranches {
  return {
    ...(defaultBaseBranch === null ? {} : { chosen: defaultBaseBranch }),
    effective: effective.defaultBaseBranch,
  };
}

/** Reads the branches once per project in a process. Never rejects, and never warns. */
export function snapProjectBranches(
  { config, apiToken }: SnapSession,
  options: RuntimeOptions,
  logger: Logger,
): Promise<SnapProjectBranches> {
  const key = JSON.stringify([config.baseUrl, config.projectId]);
  const known = reads.get(key);
  if (known !== undefined) return known;
  const whisper = (line: string) => {
    logger.debug(line);
  };
  const quiet: Logger = { debug: whisper, info: whisper, warn: whisper, error: whisper };
  const client = clientOf(
    { ...config, maxRetries: Math.min(config.maxRetries, 1) },
    options,
    quiet,
    apiToken,
  );
  const read = client
    .getSnapSettings(config.projectId)
    .then(branchesOf)
    .catch((error: unknown) => {
      logger.debug(`The Snap settings of the project were not read: ${messageOf(error)}`);
      return {};
    });
  reads.set(key, read);
  return read;
}
