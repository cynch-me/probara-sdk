/**
 * Waits for a Probara Snap build to be compared: the step of a CI that gates on visual changes
 * without the GitHub status Probara posts.
 */
import type { SnapBuild } from './api.js';
import { envReader } from './ci.js';
import { ProbaraApiError, type ProbaraClient } from './client.js';
import type { ProbaraOptions } from './config.js';
import { createConsoleLogger, redact, type Logger } from './logger.js';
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
import { detectSnapCiSource } from './snap-ci.js';
import {
  explainSnapRefusal,
  isExplainedRefusal,
  hasToken,
  resolveSnapConnection,
  signInForCommit,
  snapSecretsOf,
} from './snap-credentials.js';
import { resolveSnapSource } from './snap-source.js';

/**
 * Options of {@link waitForSnapBuild}. The connection falls back to the `PROBARA_*` variables like
 * a reporter's (`PROBARA_API_TOKEN`, `PROBARA_PROJECT`, `PROBARA_BASE_URL`). `sleep` and `now`
 * are the clock of the wait too.
 */
export interface WaitSnapOptions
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
    >,
    RuntimeOptions {
  /** The ULID of the build. Wins over the nonce and the commit. */
  buildUlid?: string | undefined;
  /** The build name the jobs sent. `PROBARA_SNAP_BUILD_NAME`, else Probara's `default` when unset. */
  buildName?: string | undefined;
  /**
   * The nonce the jobs sent, else `PROBARA_SNAP_NONCE`. Without either, the nonce the CI gives is
   * tried, then the commit, for a build sent without a nonce.
   */
  nonce?: string | undefined;
  /** The commit the build is of: `PROBARA_COMMIT`, else the one the CI or git says when unset. */
  commit?: string | undefined;
  /** The git checkout that names the commit without a CI. Defaults to the current directory. */
  cwd?: string | undefined;
  /** How long to wait for the build to be compared, in milliseconds. Defaults to 15 minutes. */
  waitTimeoutMs?: number | undefined;
  /** How long to wait between two reads of the build, in milliseconds. Defaults to 5 seconds. */
  intervalMs?: number | undefined;
}

/** What {@link waitForSnapBuild} saw. */
export interface SnapWaitSummary {
  /**
   * - `complete`: every screenshot is compared; `unacceptedChanges` says whether it has changes
   *   its review did not accept (none yet, or rejected); a reference build only when rejected.
   * - `error`, `expired`: the build ended without being compared.
   * - `timeout`: the build was still pending or in progress when the wait ran out.
   * - `disabled`: reporting is off or not configured; nothing was sent.
   * - `failed`: no build matched, or Probara refused or could not be reached (`error`).
   */
  status: 'complete' | 'error' | 'expired' | 'timeout' | 'disabled' | 'failed';
  /** The build as Probara last answered it. */
  build?: SnapBuild;
  unacceptedChanges?: boolean;
  /** Why it failed, with Probara's code and status when it answered. Never holds the token. */
  error?: { message: string; code?: string; status?: number };
}

const FAILURE = 'Could not wait for the Snap build';
const DEFAULT_WAIT_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 5000;
const NOTHING_NAMES_IT =
  'no build names the Snap build: pass its ULID, or a nonce, or set PROBARA_COMMIT to the commit it is of';

const FORK_READS_NOTHING =
  'the pull request of a fork cannot read builds without a token: the review shows on the pull request instead';

/** No build of the project has the name, the nonce or the commit a {@link findSnapBuild} looked for. */
export class SnapBuildNotFound extends Error {}

function failed(logger: Logger, message: string): SnapWaitSummary {
  logger.error(`${FAILURE}: ${message}`);
  return { status: 'failed', error: { message } };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** `ms` as minutes when whole, else as seconds. */
function durationOf(ms: number): string {
  const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`;
  return ms % 60_000 === 0
    ? plural(ms / 60_000, 'minute')
    : plural(Math.round(ms / 1000), 'second');
}

function hasUnacceptedChanges(build: SnapBuild): boolean {
  if (build.reviewStatus === 'rejected') return true;
  if (build.type === 'reference') return false;
  return build.conclusion === 'changes-detected' && build.reviewStatus !== 'accepted';
}

/** How the build compared, as Probara's status on the commit says it. */
function outcomeOf(build: SnapBuild): string {
  if (build.type === 'skipped') return 'skipped, without screenshots';
  if (build.conclusion !== 'changes-detected') return 'no visual changes';
  if (build.reviewStatus === 'accepted') return 'changes accepted';
  if (build.reviewStatus === 'rejected') return 'changes rejected';
  const { changed, added, removed } = build.diffCounts;
  if (build.type === 'reference') {
    return `reference build, ${changed} changed, ${added} added, ${removed} removed`;
  }
  return `${changed} changed, ${added} added, ${removed} removed, waiting for review`;
}

function isOver(build: SnapBuild): boolean {
  return build.jobStatus !== 'pending' && build.jobStatus !== 'progress';
}

/**
 * Waits until a Snap build is compared (`complete`), ends (`error`, `expired`) or the wait runs
 * out. The build is the one of `buildUlid`; else the newest of the build name and the nonce; else
 * the newest of the build name and the commit of the CI. It is read every `intervalMs`
 * (`GET .../snap/builds/{buildUlid}`), each read retried like any request. A build no lookup
 * finds fails at once: the jobs that send it run before the wait.
 *
 * Never rejects; failures are logged and returned in the summary.
 */
export async function waitForSnapBuild(options: WaitSnapOptions = {}): Promise<SnapWaitSummary> {
  if (!isOptionsObject(options)) {
    const logger = safeLogger(createConsoleLogger({ debug: false }), secretsOf({}, process.env));
    return failed(logger, OPTIONS_NOT_AN_OBJECT);
  }
  const secrets = snapSecretsOf(options, options.env ?? process.env);
  try {
    return await wait(options, secrets);
  } catch (thrown) {
    const error = explainSnapRefusal(thrown);
    const refused =
      error instanceof ProbaraApiError && error.status === 403 && !isExplainedRefusal(error);
    const message = redact(
      `${messageOf(error)}${refused ? `: ${loginHint(options)}` : ''}`,
      secrets,
    );
    const logger = safeLogger(options.logger ?? createConsoleLogger({ debug: false }), secrets);
    logger.error(`${FAILURE}: ${message}`);
    return {
      status: 'failed',
      error: {
        message,
        ...(error instanceof ProbaraApiError ? { code: error.code, status: error.status } : {}),
      },
    };
  }
}

/** What the way in the job used must be allowed to do. */
function loginHint(options: WaitSnapOptions): string {
  const { projectId, env = process.env } = options;
  const project = projectId ?? envReader(env)('PROBARA_PROJECT') ?? 'the project';
  if (!hasToken(options, env)) {
    return `the job signs in to Snap with its own identity, which must be allowed to read the Snap builds of ${project}: check GitHub Actions OIDC in the Snap settings of the project`;
  }
  return `PROBARA_API_TOKEN must be allowed to read the Snap builds of ${project}: an app token needs the Test reporting scope, any other token the access to the project`;
}

/** What names a build of a project, as {@link waitForSnapBuild} takes it. */
export type SnapBuildLookup = Pick<
  WaitSnapOptions,
  'buildUlid' | 'buildName' | 'nonce' | 'commit' | 'cwd'
>;

/**
 * Reads the build of `buildUlid`; else the newest of the build name and the nonce; else the newest
 * of the build name and the commit of the CI.
 *
 * @throws SnapBuildNotFound when none matches; the errors of the client when Probara refuses.
 */
export async function findSnapBuild(
  client: Pick<ProbaraClient, 'getSnapBuild' | 'listSnapBuilds'>,
  projectId: string,
  options: SnapBuildLookup = {},
  env: NonNullable<RuntimeOptions['env']> = process.env,
): Promise<SnapBuild> {
  if (options.buildUlid !== undefined) return client.getSnapBuild(projectId, options.buildUlid);
  const read = envReader(env);
  const name = options.buildName ?? read('PROBARA_SNAP_BUILD_NAME') ?? 'default';
  const nonce = options.nonce ?? read('PROBARA_SNAP_NONCE');
  const newest = async (filter: { ciNonce: string } | { commit: string }) =>
    (await client.listSnapBuilds(projectId, { name, ...filter, pageSize: 1 })).items[0];
  if (nonce !== undefined) {
    const build = await newest({ ciNonce: nonce });
    if (build === undefined) {
      throw new SnapBuildNotFound(`no Snap build named "${name}" has the nonce "${nonce}"`);
    }
    return build;
  }
  const { snapNonce } = detectSnapCiSource(env);
  const { commit } = await resolveSnapSource({ commit: options.commit, cwd: options.cwd, env });
  if (snapNonce === undefined && commit === undefined)
    throw new SnapBuildNotFound(NOTHING_NAMES_IT);
  const byNonce = snapNonce === undefined ? undefined : await newest({ ciNonce: snapNonce });
  if (byNonce !== undefined) return byNonce;
  const byCommit = commit === undefined ? undefined : await newest({ commit });
  if (byCommit !== undefined) return byCommit;
  const of = [
    ...(snapNonce === undefined ? [] : [`the nonce "${snapNonce}"`]),
    ...(commit === undefined ? [] : [`the commit ${commit}`]),
  ].join(' or ');
  throw new SnapBuildNotFound(`no Snap build named "${name}" has ${of}`);
}

/** What picks a reference build, as {@link findSnapReferenceBuild} takes it. */
export interface SnapReferenceLookup {
  /** `PROBARA_SNAP_BUILD_NAME`, else `default` when unset. */
  buildName?: string | undefined;
  /** Only the builds of this branch. */
  branch?: string | undefined;
  /** `ci` when unset. */
  mode?: 'ci' | 'monitoring' | undefined;
}

/**
 * Reads the last complete reference build of a name, in `ci` mode unless `mode` says another, of any
 * branch unless `branch` names one.
 *
 * @throws SnapBuildNotFound when there is none; the errors of the client when Probara refuses.
 */
export async function findSnapReferenceBuild(
  client: Pick<ProbaraClient, 'getSnapReferenceBuild' | 'listSnapBuilds'>,
  projectId: string,
  { buildName, branch, mode = 'ci' }: SnapReferenceLookup = {},
  env: NonNullable<RuntimeOptions['env']> = process.env,
): Promise<SnapBuild> {
  const name = buildName ?? envReader(env)('PROBARA_SNAP_BUILD_NAME') ?? 'default';
  const missing = new SnapBuildNotFound(
    `there is no reference build named "${name}"${branch === undefined ? '' : ` on the branch ${branch}`}${mode === 'ci' ? '' : ' in monitoring mode'}`,
  );
  if (branch === undefined && mode === 'ci') {
    return client.getSnapReferenceBuild(projectId, { name }).catch((error: unknown) => {
      throw error instanceof ProbaraApiError && error.status === 404 ? missing : error;
    });
  }
  const { items } = await client.listSnapBuilds(projectId, {
    name,
    mode,
    type: 'reference',
    status: 'no-changes,changes-detected',
    tokenless: 'false',
    ...(branch === undefined ? {} : { branch }),
    pageSize: 1,
  });
  const [build] = items;
  if (build === undefined) throw missing;
  return build;
}

async function wait(options: WaitSnapOptions, secrets: string[]): Promise<SnapWaitSummary> {
  const env = options.env ?? process.env;
  const { resolution, login } = resolveSnapConnection(
    {
      enabled: options.enabled,
      apiToken: options.apiToken,
      projectId: options.projectId,
      baseUrl: options.baseUrl,
      // A build is no run: the runs and projects of a reporter do not apply.
      run: { ulids: {} },
      projects: [],
      source: false,
      debug: options.debug,
      clientName: options.clientName,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
    },
    env,
  );
  const logger = safeLogger(loggerOf(resolution, options, env), secrets);
  if (!resolution.ok && resolution.disabled) {
    logger.debug(resolution.reason);
    return { status: 'disabled' };
  }
  if (!resolution.ok) return failed(logger, resolution.problems.join('; '));
  if (login === 'github-tokenless') return failed(logger, FORK_READS_NOTHING);
  const session = await signInForCommit({
    login,
    config: resolution.config,
    options,
    logger,
    secrets,
  });
  const { config } = session;
  const now = () => (options.now ?? (() => new Date()))().getTime();
  const sleep = options.sleep ?? defaultSleep;
  const waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const deadline = now() + waitTimeoutMs;
  const client = clientOf(config, options, logger, session.apiToken);

  let build: SnapBuild;
  try {
    build = await findSnapBuild(client, config.projectId, options, env);
  } catch (error) {
    if (error instanceof SnapBuildNotFound) return failed(logger, error.message);
    throw error;
  }
  if (!isOver(build)) logger.info(`Waiting for the Snap build #${build.number}: ${build.url}`);
  while (!isOver(build)) {
    const left = deadline - now();
    if (left <= 0) {
      logger.error(
        `Gave up waiting for the Snap build #${build.number} after ${durationOf(waitTimeoutMs)}: it is still ${build.jobStatus}: ${build.url}`,
      );
      return { status: 'timeout', build };
    }
    await sleep(Math.min(intervalMs, left));
    build = await client.getSnapBuild(config.projectId, build.ulid);
    logger.debug(`The Snap build #${build.number} is ${build.jobStatus}`);
  }
  if (build.jobStatus === 'complete') {
    logger.info(`The Snap build #${build.number} is complete: ${outcomeOf(build)}: ${build.url}`);
    return { status: 'complete', build, unacceptedChanges: hasUnacceptedChanges(build) };
  }
  if (build.jobStatus === 'expired') {
    logger.error(
      `The Snap build #${build.number} expired before every screenshot arrived: ${build.url}`,
    );
    return { status: 'expired', build };
  }
  const code = build.errorCode === null ? '' : ` (${build.errorCode})`;
  logger.error(`The Snap build #${build.number} ended with an error${code}: ${build.url}`);
  return { status: 'error', build };
}
