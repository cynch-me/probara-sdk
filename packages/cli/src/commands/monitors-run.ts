/**
 * `probara monitors run <slug> -- <command...>`: runs a cron job's command between an
 * `in_progress` check-in and an `ok` or `error` one with its duration, and exits with the
 * command's exit code. Check-ins that cannot be sent never stop the command nor change its code.
 */
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { resolveBooleanSetting, resolveTextSetting } from '@probara/core';
import { EXIT_COMMAND_NOT_STARTED, EXIT_OK, EXIT_USAGE } from '../exit-codes.js';
import {
  checkInEnvelope,
  ingestTargetOf,
  INTERVAL_UNITS,
  newCheckInId,
  type CheckInPayload,
  type IngestTarget,
  type IntervalUnit,
  type MonitorConfigPayload,
} from '../monitors/check-in.js';
import { stringOf, UsageError, type ParsedCommandLine } from '../options.js';
import { VERSION } from '../version.js';
import type { CommandContext } from './context.js';

const HELP = 'probara monitors run';
const DEFAULT_ENVIRONMENT = 'production';
const SEND_TIMEOUT_MS = 30_000;
const SIGNAL_EXIT_BASE = 128;
const CLI_SDK = { name: 'probara.cli', version: VERSION } as const;
const CONFIG_FLAGS = [
  'check-in-margin',
  'max-runtime',
  'timezone',
  'failure-issue-threshold',
  'recovery-threshold',
] as const;
const INTERVAL = new RegExp(`^(\\d+)\\s*(${INTERVAL_UNITS.join('|')})s?$`, 'i');

function integerOf(values: ParsedCommandLine['values'], name: string): number | undefined {
  const value = values.get(name);
  return typeof value === 'number' ? value : undefined;
}

function intervalOf(text: string): { value: number; unit: IntervalUnit } {
  const match = INTERVAL.exec(text.trim());
  const value = Number(match?.[1]);
  if (match === null || value === 0) {
    throw new UsageError(
      `--interval takes a count and a unit (${INTERVAL_UNITS.join(', ')}), such as "6 hour", not "${text}"`,
      HELP,
    );
  }
  return { value, unit: (match[2] ?? '').toLowerCase() as IntervalUnit };
}

function monitorConfigOf(values: ParsedCommandLine['values']): MonitorConfigPayload | undefined {
  const crontab = stringOf(values, 'schedule');
  const interval = stringOf(values, 'interval');
  if (crontab !== undefined && interval !== undefined) {
    throw new UsageError('--schedule and --interval cannot be given together', HELP);
  }
  if (crontab === undefined && interval === undefined) {
    const given = CONFIG_FLAGS.find((flag) => values.has(flag));
    if (given !== undefined)
      throw new UsageError(`--${given} needs --schedule or --interval`, HELP);
    return undefined;
  }
  const schedule =
    crontab === undefined
      ? { type: 'interval' as const, ...intervalOf(interval ?? '') }
      : { type: 'crontab' as const, value: crontab.trim() };
  const margin = integerOf(values, 'check-in-margin');
  const maxRuntime = integerOf(values, 'max-runtime');
  const timezone = stringOf(values, 'timezone')?.trim();
  const failure = integerOf(values, 'failure-issue-threshold');
  const recovery = integerOf(values, 'recovery-threshold');
  return {
    schedule,
    ...(margin === undefined ? {} : { checkin_margin: margin }),
    ...(maxRuntime === undefined ? {} : { max_runtime: maxRuntime }),
    ...(timezone === undefined || timezone === '' ? {} : { timezone }),
    ...(failure === undefined ? {} : { failure_issue_threshold: failure }),
    ...(recovery === undefined ? {} : { recovery_threshold: recovery }),
  };
}

type Ended = { kind: 'exited'; code: number } | { kind: 'not-started'; reason: string };

function exitCodeOf(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  const number = signal === null ? undefined : constants.signals[signal];
  return number === undefined ? 1 : SIGNAL_EXIT_BASE + number;
}

function runChild(argv: readonly string[], slug: string, context: CommandContext): Promise<Ended> {
  const [program = '', ...args] = argv;
  return new Promise((resolve) => {
    const child = spawn(program, args, {
      cwd: context.io.cwd,
      env: { ...context.io.env, PROBARA_MONITOR_SLUG: slug },
      stdio: 'inherit',
    });
    const unsubscribe = context.io.stopSignals?.((signal) => {
      child.kill(signal as NodeJS.Signals);
    });
    child.once('error', (error) => {
      unsubscribe?.();
      resolve({ kind: 'not-started', reason: error.message });
    });
    child.once('exit', (code, signal) => {
      unsubscribe?.();
      resolve({ kind: 'exited', code: exitCodeOf(code, signal) });
    });
  });
}

async function sendCheckIn(
  target: IngestTarget,
  payload: CheckInPayload,
  context: CommandContext,
): Promise<void> {
  const send = context.io.fetch ?? globalThis.fetch;
  const failure = `Could not send the ${payload.status} check-in of monitor ${payload.monitor_slug}`;
  try {
    const response = await send(target.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=UTF-8',
        'probara-error-key': target.key,
        'User-Agent': `probara-cli/${VERSION} node/${process.versions.node}`,
      },
      body: checkInEnvelope(payload, CLI_SDK, context.io.now?.() ?? new Date()),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) context.logger.warn(`${failure}: Probara answered ${response.status}`);
  } catch (error) {
    context.logger.warn(`${failure}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function monitorsRunCommand(
  { values, positionals }: ParsedCommandLine,
  context: CommandContext,
  _clientName: string,
  args: readonly string[],
): Promise<number> {
  const terminator = args.indexOf('--');
  const command = terminator === -1 ? [] : args.slice(terminator + 1);
  const [slug, extra] = positionals.slice(0, positionals.length - command.length);
  if (slug === undefined)
    throw new UsageError(
      'Give the monitor slug: probara monitors run <slug> -- <command...>',
      HELP,
    );
  if (extra !== undefined) throw new UsageError(`Unexpected argument "${extra}"`, HELP);
  if (command.length === 0) throw new UsageError('Give the command to run after --', HELP);
  const monitorConfig = monitorConfigOf(values);
  const environment = stringOf(values, 'environment')?.trim() || DEFAULT_ENVIRONMENT;

  const enabled = resolveBooleanSetting(undefined, 'enabled', 'PROBARA_ENABLED', context.io.env);
  if (enabled.problem !== undefined) {
    context.logger.error(enabled.problem);
    return EXIT_USAGE;
  }
  const dsn = resolveTextSetting(stringOf(values, 'dsn'), '--dsn', 'PROBARA_DSN', context.io.env);
  let target: IngestTarget | undefined;
  if (enabled.value !== false) {
    if (dsn.value === undefined) {
      context.logger.error(
        'No DSN: pass --dsn or set PROBARA_DSN, the DSN of the project the error monitoring SDKs use',
      );
      return EXIT_USAGE;
    }
    target = ingestTargetOf(dsn.value);
    if (target === undefined) {
      context.logger.error('The DSN is not valid: it looks like https://<key>@app.probara.net/1');
      return EXIT_USAGE;
    }
  } else {
    context.logger.info('Probara reporting is disabled by PROBARA_ENABLED: no check-in is sent');
  }

  const checkInId = newCheckInId();
  const base = { check_in_id: checkInId, monitor_slug: slug, environment };
  if (target !== undefined) {
    await sendCheckIn(
      target,
      {
        ...base,
        status: 'in_progress',
        ...(monitorConfig === undefined ? {} : { monitor_config: monitorConfig }),
      },
      context,
    );
  }
  const started = performance.now();
  const ended = await runChild(command, slug, context);
  const duration = (performance.now() - started) / 1000;
  if (ended.kind === 'not-started') {
    context.logger.error(`Could not start ${command[0] ?? ''}: ${ended.reason}`);
  }
  const exitCode = ended.kind === 'exited' ? ended.code : EXIT_COMMAND_NOT_STARTED;
  if (target !== undefined) {
    await sendCheckIn(
      target,
      { ...base, status: exitCode === EXIT_OK ? 'ok' : 'error', duration },
      context,
    );
  }
  return exitCode;
}
