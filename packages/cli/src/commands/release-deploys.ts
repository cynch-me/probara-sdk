/**
 * `probara releases deploys <version> new` records a deploy of a release to an environment, which
 * resolves the issues of the error monitoring marked to resolve on the next deploy there.
 */
import { resolveSetup } from '../configuration.js';
import { EXIT_OK, EXIT_REPORTING_FAILED, EXIT_USAGE } from '../exit-codes.js';
import { sendWithRetries } from '../http/retry.js';
import { stringOf, toCoreOptions, UsageError, type ParsedCommandLine } from '../options.js';
import type { CommandContext } from './context.js';

const HELP = 'probara releases deploys new';
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
const UNIX_SECONDS = /^\d{1,11}$/;

interface Body {
  environment: string;
  name?: string;
  url?: string;
  dateStarted?: number;
  dateFinished?: number;
}

interface ResolvedIssue {
  ulid: string;
  displayId: string;
}

interface Recorded {
  deploy: Record<string, unknown>;
  resolvedIssues: ResolvedIssue[];
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The epoch milliseconds of an ISO 8601 time with its offset, or of unix seconds. */
export function timeOf(value: string | undefined, flag: string, help = HELP): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  const ms = UNIX_SECONDS.test(text)
    ? Number(text) * 1000
    : ISO_TIME.test(text)
      ? Date.parse(text)
      : Number.NaN;
  if (Number.isNaN(ms)) {
    throw new UsageError(
      `${flag} takes an ISO 8601 time, such as 2026-11-28T10:00:00Z, or unix seconds, not "${value}"`,
      help,
    );
  }
  return ms;
}

function bodyOf(values: ParsedCommandLine['values']): Body {
  const environment = stringOf(values, 'environment')?.trim() ?? '';
  if (environment === '') {
    throw new UsageError(
      '--environment is required: the environment the release was deployed to',
      HELP,
    );
  }
  const name = stringOf(values, 'name');
  const url = stringOf(values, 'url');
  const dateStarted = timeOf(stringOf(values, 'started'), '--started');
  const dateFinished = timeOf(stringOf(values, 'finished'), '--finished');
  if (dateStarted !== undefined && dateFinished !== undefined && dateStarted > dateFinished) {
    throw new UsageError('--started must not be after --finished', HELP);
  }
  return {
    environment,
    ...(name === undefined ? {} : { name }),
    ...(url === undefined ? {} : { url }),
    ...(dateStarted === undefined ? {} : { dateStarted }),
    ...(dateFinished === undefined ? {} : { dateFinished }),
  };
}

export async function newDeployCommand(
  { values, positionals }: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  const { io, logger, output } = context;
  const [release = '', ...extra] = positionals;
  if (extra[0] !== undefined) throw new UsageError(`Unexpected argument "${extra[0]}"`, HELP);
  const dryRun = values.get('dry-run') === true;
  const json = values.get('json') === true;
  const options = { ...toCoreOptions('releases deploys new', values, io.cwd), clientName };
  const setup = resolveSetup(options, io.env, { requireCredentials: !dryRun, now: io.now });
  logger.debugEnabled = setup.kind === 'ready' ? setup.config.debug : values.get('debug') === true;
  for (const warning of setup.warnings) logger.debug(warning);
  if (setup.kind === 'invalid') {
    for (const problem of setup.problems) logger.error(problem);
    return EXIT_USAGE;
  }

  const body = bodyOf(values);
  if (dryRun) {
    output.json(json ? { status: 'dry-run', release, body } : body);
    logger.info(
      `Dry run: a deploy of release ${release} to ${body.environment} would be recorded; nothing was sent`,
    );
    return EXIT_OK;
  }
  if (setup.kind === 'disabled') {
    logger.info(`${setup.reason}: no deploy was sent`);
    if (json) output.json({ status: 'disabled' });
    return EXIT_OK;
  }

  const { config } = setup;
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/api/v1/projects/${encodeURIComponent(
    config.projectId,
  )}/error-monitoring/releases/${encodeURIComponent(release)}/deploys`;
  const sent = await sendWithRetries(
    {
      apiToken: config.apiToken,
      timeoutMs: config.timeoutMs,
      maxRetries: config.maxRetries,
      fetch: io.fetch ?? globalThis.fetch,
      sleep: io.sleep ?? defaultSleep,
      now: () => io.now?.().getTime() ?? Date.now(),
      warn: (message) => {
        logger.warn(message);
      },
    },
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': `${clientName} node/${process.versions.node}`,
      },
      body: JSON.stringify(body),
    },
    `Recording the deploy of release ${release}`,
  );
  const recorded = sent.ok ? await recordedOf(sent.response) : undefined;
  if (recorded === undefined) {
    const error = sent.ok
      ? 'Probara answered with a body that is not the recorded deploy'
      : sent.error;
    logger.error(`Could not record the deploy of release ${release}: ${error}`);
    if (json) output.json({ status: 'failed', release, error });
    return EXIT_REPORTING_FAILED;
  }
  logger.info(`Recorded the deploy of release ${release} to ${body.environment}`);
  if (recorded.resolvedIssues.length > 0) {
    logger.info(`Resolved ${recorded.resolvedIssues.map(({ displayId }) => displayId).join(', ')}`);
  }
  if (json) {
    output.json({
      status: 'recorded',
      release,
      deploy: recorded.deploy,
      resolvedIssues: recorded.resolvedIssues,
    });
  }
  return EXIT_OK;
}

async function recordedOf(response: Response): Promise<Recorded | undefined> {
  try {
    const answer = (await response.json()) as Record<string, unknown> | null;
    if (answer === null || typeof answer.ulid !== 'string') return undefined;
    const { resolvedIssues, ...deploy } = answer;
    return Array.isArray(resolvedIssues)
      ? { deploy, resolvedIssues: resolvedIssues as ResolvedIssue[] }
      : undefined;
  } catch {
    return undefined;
  }
}
