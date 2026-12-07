/**
 * `probara releases new|finalize|archive|restore <version>` create a release of the error
 * monitoring before its events arrive, mark it released, and hide it from or bring it back to the
 * release list.
 */
import { resolveSetup } from '../configuration.js';
import { EXIT_OK, EXIT_REPORTING_FAILED, EXIT_USAGE } from '../exit-codes.js';
import { sendWithRetries } from '../http/retry.js';
import {
  stringOf,
  toCoreOptions,
  UsageError,
  type CommandName,
  type ParsedCommandLine,
} from '../options.js';
import type { CommandContext } from './context.js';
import { timeOf } from './release-deploys.js';

type LifecycleCommand = Extract<
  CommandName,
  'releases new' | 'releases finalize' | 'releases archive' | 'releases restore'
>;

interface Request {
  method: 'POST' | 'PATCH';
  path: string;
  body: Record<string, unknown>;
  /** What the log says was done, such as "Created release shop@1.4.2". */
  done: (release: string, created: boolean) => string;
  doing: string;
  /** The verb the failure log names, such as "create". */
  action: string;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function newBody(values: ParsedCommandLine['values'], now: () => number): Record<string, unknown> {
  const ref = stringOf(values, 'ref')?.trim();
  const url = stringOf(values, 'url')?.trim();
  const released = timeOf(stringOf(values, 'released'), '--released', 'probara releases new');
  const dateReleased = released ?? (values.get('finalize') === true ? now() : undefined);
  return {
    ...(ref === undefined || ref === '' ? {} : { ref }),
    ...(url === undefined || url === '' ? {} : { url }),
    ...(dateReleased === undefined ? {} : { dateReleased }),
  };
}

function requestOf(
  command: LifecycleCommand,
  release: string,
  values: ParsedCommandLine['values'],
  now: () => number,
): Request {
  const encoded = encodeURIComponent(release);
  switch (command) {
    case 'releases new':
      return {
        method: 'POST',
        path: 'releases',
        body: { version: release, ...newBody(values, now) },
        doing: `Creating release ${release}`,
        action: 'create',
        done: (version, created) =>
          created ? `Created release ${version}` : `Release ${version} already exists`,
      };
    case 'releases finalize':
      return {
        method: 'PATCH',
        path: `releases/${encoded}`,
        body: {
          dateReleased:
            timeOf(stringOf(values, 'released'), '--released', 'probara releases finalize') ??
            now(),
        },
        doing: `Finalizing release ${release}`,
        action: 'finalize',
        done: (version) => `Finalized release ${version}`,
      };
    case 'releases archive':
      return {
        method: 'PATCH',
        path: `releases/${encoded}`,
        body: { status: 'archived' },
        doing: `Archiving release ${release}`,
        action: 'archive',
        done: (version) => `Archived release ${version}`,
      };
    case 'releases restore':
      return {
        method: 'PATCH',
        path: `releases/${encoded}`,
        body: { status: 'open' },
        doing: `Restoring release ${release}`,
        action: 'restore',
        done: (version) => `Restored release ${version}`,
      };
  }
}

async function releaseOf(response: Response): Promise<Record<string, unknown> | undefined> {
  try {
    const answer = (await response.json()) as Record<string, unknown> | null;
    return answer !== null && typeof answer.version === 'string' ? answer : undefined;
  } catch {
    return undefined;
  }
}

async function runLifecycle(
  command: LifecycleCommand,
  { values, positionals }: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  const { io, logger, output } = context;
  const help = `probara ${command}`;
  const [release, ...extra] = positionals;
  if (release === undefined || release.trim() === '') {
    throw new UsageError(`Give the release version: probara ${command} <version>`, help);
  }
  if (extra[0] !== undefined) throw new UsageError(`Unexpected argument "${extra[0]}"`, help);
  const dryRun = values.get('dry-run') === true;
  const json = values.get('json') === true;
  const options = { ...toCoreOptions(command, values, io.cwd), clientName };
  const setup = resolveSetup(options, io.env, { requireCredentials: !dryRun, now: io.now });
  logger.debugEnabled = setup.kind === 'ready' ? setup.config.debug : values.get('debug') === true;
  for (const warning of setup.warnings) logger.debug(warning);
  if (setup.kind === 'invalid') {
    for (const problem of setup.problems) logger.error(problem);
    return EXIT_USAGE;
  }

  const now = () => io.now?.().getTime() ?? Date.now();
  const request = requestOf(command, release, values, now);
  if (dryRun) {
    output.json(json ? { status: 'dry-run', release, body: request.body } : request.body);
    logger.info(
      `Dry run: the request to ${request.action} release ${release} was printed; nothing was sent`,
    );
    return EXIT_OK;
  }
  if (setup.kind === 'disabled') {
    logger.info(`${setup.reason}: nothing was sent`);
    if (json) output.json({ status: 'disabled' });
    return EXIT_OK;
  }

  const { config } = setup;
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/api/v1/projects/${encodeURIComponent(
    config.projectId,
  )}/error-monitoring/${request.path}`;
  const sent = await sendWithRetries(
    {
      apiToken: config.apiToken,
      timeoutMs: config.timeoutMs,
      maxRetries: config.maxRetries,
      fetch: io.fetch ?? globalThis.fetch,
      sleep: io.sleep ?? defaultSleep,
      now,
      warn: (message) => {
        logger.warn(message);
      },
    },
    endpoint,
    {
      method: request.method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': `${clientName} node/${process.versions.node}`,
      },
      body: JSON.stringify(request.body),
    },
    request.doing,
  );
  const answer = sent.ok ? await releaseOf(sent.response) : undefined;
  if (answer === undefined) {
    const error = sent.ok ? 'Probara answered with a body that is not a release' : sent.error;
    logger.error(`Could not ${request.action} release ${release}: ${error}`);
    if (json) output.json({ status: 'failed', release, error });
    return EXIT_REPORTING_FAILED;
  }
  const created = sent.ok && sent.response.status === 201;
  logger.info(request.done(release, command !== 'releases new' || created));
  const resolved = Array.isArray(answer.resolvedIssues)
    ? (answer.resolvedIssues as { displayId: string }[])
    : [];
  if (resolved.length > 0) {
    logger.info(`Resolved ${resolved.map(({ displayId }) => displayId).join(', ')}`);
  }
  if (json) output.json({ status: created ? 'created' : 'recorded', release: answer });
  return EXIT_OK;
}

export function newReleaseCommand(
  parsed: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  return runLifecycle('releases new', parsed, context, clientName);
}

export function finalizeReleaseCommand(
  parsed: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  return runLifecycle('releases finalize', parsed, context, clientName);
}

export function archiveReleaseCommand(
  parsed: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  return runLifecycle('releases archive', parsed, context, clientName);
}

export function restoreReleaseCommand(
  parsed: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  return runLifecycle('releases restore', parsed, context, clientName);
}
