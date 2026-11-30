/**
 * `probara releases gate <version>` evaluates the gate of a release, the thresholds the project
 * sets on its health, its issues and its linked test runs, and exits 1 when it fails.
 */
import { resolveSetup } from '../configuration.js';
import { EXIT_GATE_FAILED, EXIT_OK, EXIT_USAGE } from '../exit-codes.js';
import { sendWithRetries } from '../http/retry.js';
import { stringOf, toCoreOptions, UsageError, type ParsedCommandLine } from '../options.js';
import type { CommandContext } from './context.js';

const HELP = 'probara releases gate';
const PERIODS = ['24h', '7d', '14d', '30d', '90d'];
const KEY_WIDTH = 'unresolved_high_priority_issues'.length + 2;
const STATUS_WIDTH = 'not_enough_data'.length + 2;

interface Criterion {
  key: string;
  status: string;
  reason: string;
}

interface Evaluation {
  status: 'pass' | 'fail';
  criteria: Criterion[];
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The query string of --period and --environment, empty without them. */
function queryOf(values: ParsedCommandLine['values']): string {
  const period = stringOf(values, 'period');
  if (period !== undefined && !PERIODS.includes(period)) {
    throw new UsageError(`--period takes 24h, 7d, 14d, 30d or 90d, not "${period}"`, HELP);
  }
  const environment = stringOf(values, 'environment')?.trim();
  const query = new URLSearchParams();
  if (period !== undefined) query.set('statsPeriod', period);
  if (environment !== undefined && environment !== '') query.set('environment', environment);
  const text = query.toString();
  return text === '' ? '' : `?${text}`;
}

export async function releaseGateCommand(
  { values, positionals }: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  const { io, logger, output } = context;
  const [release, ...extra] = positionals;
  if (release === undefined || release.trim() === '') {
    throw new UsageError('Give the release version: probara releases gate <version>', HELP);
  }
  if (extra[0] !== undefined) throw new UsageError(`Unexpected argument "${extra[0]}"`, HELP);
  const json = values.get('json') === true;
  const query = queryOf(values);
  const options = { ...toCoreOptions('releases gate', values, io.cwd), clientName };
  const setup = resolveSetup(options, io.env, { requireCredentials: true, now: io.now });
  logger.debugEnabled = setup.kind === 'ready' ? setup.config.debug : values.get('debug') === true;
  for (const warning of setup.warnings) logger.debug(warning);
  if (setup.kind === 'invalid') {
    for (const problem of setup.problems) logger.error(problem);
    return EXIT_USAGE;
  }
  if (setup.kind === 'disabled') {
    logger.info(`${setup.reason}: no gate was evaluated`);
    if (json) output.json({ status: 'disabled' });
    return EXIT_OK;
  }

  const { config } = setup;
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/api/v1/projects/${encodeURIComponent(
    config.projectId,
  )}/error-monitoring/releases/${encodeURIComponent(release)}/gate${query}`;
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
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': `${clientName} node/${process.versions.node}`,
      },
    },
    `Evaluating the gate of release ${release}`,
  );
  const answer = sent.ok ? await evaluationOf(sent.response) : undefined;
  if (answer === undefined) {
    const error = sent.ok
      ? 'Probara answered with a body that is not a gate evaluation'
      : sent.error;
    logger.error(`Could not evaluate the gate of release ${release}: ${error}`);
    if (json) output.json({ status: 'failed', release, error });
    return EXIT_USAGE;
  }
  const { evaluation, body } = answer;
  if (json) output.json(body);
  else {
    for (const { key, status, reason } of evaluation.criteria) {
      output.line(`${key.padEnd(KEY_WIDTH)}${status.padEnd(STATUS_WIDTH)}${reason}`);
    }
  }
  if (evaluation.status === 'fail') {
    logger.error(`Release ${release} fails its gate`);
    return EXIT_GATE_FAILED;
  }
  logger.info(`Release ${release} passes its gate`);
  return EXIT_OK;
}

function isCriterion(value: unknown): value is Criterion {
  if (typeof value !== 'object' || value === null) return false;
  const { key, status, reason } = value as Record<string, unknown>;
  return typeof key === 'string' && typeof status === 'string' && typeof reason === 'string';
}

async function evaluationOf(
  response: Response,
): Promise<{ evaluation: Evaluation; body: unknown } | undefined> {
  try {
    const body = (await response.json()) as Record<string, unknown> | null;
    if (body === null) return undefined;
    const { status, criteria } = body;
    if (status !== 'pass' && status !== 'fail') return undefined;
    if (!Array.isArray(criteria) || !criteria.every(isCriterion)) return undefined;
    return { evaluation: { status, criteria }, body };
  } catch {
    return undefined;
  }
}
