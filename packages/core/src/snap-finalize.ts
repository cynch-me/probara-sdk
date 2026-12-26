/**
 * Completes a Probara Snap build whose machines joined it by their nonce, without a shard total:
 * the last step of a run split across machines, after every machine sent its screenshots.
 */
import type { SnapBuild } from './api.js';
import { envReader } from './ci.js';
import { createIdempotencyKey, ProbaraApiError, type ProbaraClient } from './client.js';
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
import { snapComparisonsOf } from './snap-comparisons.js';
import {
  explainSnapRefusal,
  resolveSnapConnection,
  signInForCommit,
  snapForkNonce,
  snapSecretsOf,
} from './snap-credentials.js';
import { snapNonceOf } from './snap-settings.js';

/**
 * Options of {@link finalizeSnapBuildByNonce}. The connection falls back to the `PROBARA_*`
 * variables like a reporter's (`PROBARA_API_TOKEN`, `PROBARA_PROJECT`, `PROBARA_BASE_URL`), then to the sign-in of the
 * job on GitHub Actions, as for {@link uploadSnapScreenshots}.
 */
export interface FinalizeSnapOptions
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
  /**
   * The build name the machines sent, else `PROBARA_SNAP_BUILD_NAME`. Without either, every build of the nonce
   * is finalized, and it fails when they cannot be listed.
   */
  buildName?: string | undefined;
  /** The nonce the machines sent. `PROBARA_SNAP_NONCE`, else what the CI gives when unset. */
  nonce?: string | undefined;
}

/** A build {@link finalizeSnapBuildByNonce} finalized. */
export interface SnapFinalizedBuild {
  ulid: string;
  number: number;
  url: string;
  jobStatus: SnapBuild['jobStatus'];
}

/** What {@link finalizeSnapBuildByNonce} did. */
export interface SnapFinalizeSummary {
  /**
   * - `finalized`: the build is complete and Probara compares it; `build.url` is its page.
   *   A build that was already finalized answers the same.
   * - `disabled`: reporting is off or not configured; nothing was sent.
   * - `failed`: no nonce is known, or Probara refused or could not be reached (`error`). Of several builds, one is
   *   enough, and `builds` holds the others.
   */
  status: 'finalized' | 'disabled' | 'failed';
  /** The build, or the first of `builds`. */
  build?: SnapFinalizedBuild;
  /** Without a build name: every finalized build of the nonce, the oldest first. */
  builds?: (SnapFinalizedBuild & { name: string })[];
  /** Why it failed, with Probara's code and status when it answered. Never holds the token. */
  error?: { message: string; code?: string; status?: number };
}

const FAILURE = 'Could not finalize the Snap build';
const NONCE_MISSING =
  'no nonce names the build, and this CI gives none: set PROBARA_SNAP_NONCE to the value its machines sent';

function failed(logger: Logger, message: string): SnapFinalizeSummary {
  logger.error(`${FAILURE}: ${message}`);
  return { status: 'failed', error: { message } };
}

/** How a refusal reads in the summary and the log. Never holds a secret. */
function refusalOf(thrown: unknown, secrets: string[]): NonNullable<SnapFinalizeSummary['error']> {
  const error = explainSnapRefusal(thrown);
  return {
    message: redact(messageOf(error), secrets),
    ...(error instanceof ProbaraApiError ? { code: error.code, status: error.status } : {}),
  };
}

/**
 * Finalizes the Snap build of a name and a nonce, or every build of the nonce without a name
 * (`POST /api/v1/projects/{projectId}/snap/builds:finalize`), retried like any request. Probara
 * refuses a build no machine sent (404), one without a finalized shard yet or that failed (409),
 * and one its shard total completes (422), which is left alone when no name asks for it. The page of each build is logged.
 *
 * Never rejects; failures are logged and returned in the summary.
 */
export async function finalizeSnapBuildByNonce(
  options: FinalizeSnapOptions = {},
): Promise<SnapFinalizeSummary> {
  if (!isOptionsObject(options)) {
    const logger = safeLogger(createConsoleLogger({ debug: false }), secretsOf({}, process.env));
    return failed(logger, OPTIONS_NOT_AN_OBJECT);
  }
  const secrets = snapSecretsOf(options, options.env ?? process.env);
  try {
    return await finalize(options, secrets);
  } catch (thrown) {
    const error = refusalOf(thrown, secrets);
    const logger = safeLogger(options.logger ?? createConsoleLogger({ debug: false }), secrets);
    logger.error(`${FAILURE}: ${error.message}`);
    return { status: 'failed', error };
  }
}

/** How many screenshots the build holds, as a message says it: `screenshotCount` leaves out the ones not charged. */
async function heldBy(client: ProbaraClient, projectId: string, build: SnapBuild): Promise<string> {
  try {
    const comparisons = await snapComparisonsOf(client, projectId, build.ulid);
    const count = comparisons.filter(({ compare }) => compare !== null).length;
    return ` (${count} ${count === 1 ? 'screenshot' : 'screenshots'})`;
  } catch {
    return '';
  }
}

const NAMES_LISTED = 200;

/** The builds the machines of the nonce sent and no shard total completes, the oldest first. */
async function openBuilds(
  client: ProbaraClient,
  projectId: string,
  ciNonce: string,
): Promise<SnapBuild[]> {
  const builds = new Map<string, SnapBuild>();
  for (let page = 1; ; page += 1) {
    const query = { ciNonce, pageSize: NAMES_LISTED, ...(page === 1 ? {} : { page }) };
    const { items } = await client.listSnapBuilds(projectId, query);
    for (const build of items) builds.set(build.name, build);
    if (items.length < NAMES_LISTED) break;
  }
  return [...builds.values()].filter(({ shardTotal }) => shardTotal === null).reverse();
}

async function finalize(
  options: FinalizeSnapOptions,
  secrets: string[],
): Promise<SnapFinalizeSummary> {
  const env = options.env ?? process.env;
  const connection = resolveSnapConnection(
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
  const { resolution, login } = connection;
  const logger = safeLogger(loggerOf(resolution, options, env), secrets);
  if (!resolution.ok && resolution.disabled) {
    logger.debug(resolution.reason);
    return { status: 'disabled' };
  }
  if (!resolution.ok) return failed(logger, resolution.problems.join('; '));
  const { config } = resolution;
  const nonce = snapNonceOf(options.nonce, env);
  if (nonce === undefined) return failed(logger, NONCE_MISSING);
  const ciNonce = login === 'github-tokenless' ? snapForkNonce(nonce, env) : nonce;
  const session = await signInForCommit({ login, config, options, logger, secrets });

  const name = options.buildName ?? envReader(env)('PROBARA_SNAP_BUILD_NAME');
  const client = clientOf(session.config, options, logger, { apiToken: session.apiToken });
  const { projectId } = session.config;
  const shownAs = (given: string) => (given === 'default' ? '' : ` "${given}"`);
  const finalizeNamed = async (body: { name?: string }): Promise<SnapFinalizedBuild> => {
    const build = await client.finalizeSnapBuildByNonce(
      projectId,
      { ...body, ciNonce },
      { idempotencyKey: createIdempotencyKey() },
    );
    const held = await heldBy(client, projectId, build);
    logger.info(
      `Finalized the Snap build #${build.number}${shownAs(body.name ?? 'default')}${held}: ${build.url}`,
    );
    const { ulid, number, url, jobStatus } = build;
    return { ulid, number, url, jobStatus };
  };
  let joined: SnapBuild[] = [];
  if (name === undefined && login !== 'github-tokenless') {
    try {
      joined = await openBuilds(client, projectId, ciNonce);
    } catch (thrown) {
      const { message, ...answer } = refusalOf(thrown, secrets);
      const explained = `the builds of the nonce could not be listed, and any of them would stay open (give the name of one to finalize it alone): ${message}`;
      logger.error(`${FAILURE}: ${explained}`);
      return { status: 'failed', error: { message: explained, ...answer } };
    }
  }
  if (joined.length === 0) {
    const build = await finalizeNamed(name === undefined ? {} : { name });
    return { status: 'finalized', build };
  }

  const builds: NonNullable<SnapFinalizeSummary['builds']> = [];
  let error: SnapFinalizeSummary['error'];
  for (const { name: joinedName, ulid, number, url, jobStatus } of joined) {
    if (jobStatus === 'progress' || jobStatus === 'complete') {
      logger.info(`The Snap build #${number}${shownAs(joinedName)} was already finalized: ${url}`);
      builds.push({ name: joinedName, ulid, number, url, jobStatus });
      continue;
    }
    try {
      builds.push({ name: joinedName, ...(await finalizeNamed({ name: joinedName })) });
    } catch (thrown) {
      const refusal = refusalOf(thrown, secrets);
      logger.error(`${FAILURE} #${number}${shownAs(joinedName)}: ${refusal.message}`);
      error ??= refusal;
    }
  }
  const [build] = builds;
  return {
    status: error === undefined ? 'finalized' : 'failed',
    ...(build === undefined
      ? {}
      : {
          build: {
            ulid: build.ulid,
            number: build.number,
            url: build.url,
            jobStatus: build.jobStatus,
          },
        }),
    builds,
    ...(error === undefined ? {} : { error }),
  };
}
