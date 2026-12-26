/**
 * How a reporter whose tool leaves it no way to change the exit code hands its quarantine decision
 * to `probara run`, which started the tool: one line per run in a file the command names in the
 * environment. Without the command there is no file, and the exit code stays the tool's.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import type { QuarantineSummary } from './quarantine.js';

/** Set by `probara run`: the file the reporters of its command write their verdicts to. */
export const RUN_VERDICT_VARIABLE = 'PROBARA_RUN_VERDICT_FILE';
/** Set by `probara run`: the command line it started. */
export const RUN_COMMAND_VARIABLE = 'PROBARA_RUN_COMMAND';
/** Set to `1` by `probara run --dry-run`: the reporters of its command send nothing. */
export const RUN_DRY_RUN_VARIABLE = 'PROBARA_RUN_DRY_RUN';

export interface RunVerdict {
  /** The reporter that decided. */
  client: string;
  /** What quarantine decided, or `snap_failed`: the run must fail, whatever quarantine excuses. */
  status: QuarantineSummary['status'] | 'snap_failed';
  /** The exit codes the tool ends with for the failures the verdict is about, and no other. */
  exitCodes: number[];
}

/** The file to write a verdict to; none when `probara run` did not start the tool. */
export function verdictFileOf(env: Record<string, string | undefined>): string | undefined {
  const file = env[RUN_VERDICT_VARIABLE]?.trim();
  return file === undefined || file === '' ? undefined : file;
}

/** Whether `probara run --dry-run` started the process: quarantine decides, and nothing is sent. */
export function isWrappedDryRun(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[RUN_DRY_RUN_VARIABLE] === '1';
}

/** Whether the verdict was written. Never throws: without it, the exit code stays the tool's. */
export function writeRunVerdict(file: string, verdict: RunVerdict): boolean {
  try {
    appendFileSync(file, `${JSON.stringify(verdict)}\n`);
    return true;
  } catch {
    return false;
  }
}

function isVerdict(value: unknown): value is RunVerdict {
  if (typeof value !== 'object' || value === null) return false;
  const { client, status, exitCodes } = value as Partial<Record<keyof RunVerdict, unknown>>;
  return (
    typeof client === 'string' &&
    typeof status === 'string' &&
    Array.isArray(exitCodes) &&
    exitCodes.every((code) => Number.isInteger(code))
  );
}

/** The verdicts of `file`; `undefined` when it is missing or any line of it is not a verdict. */
export function readRunVerdicts(file: string): RunVerdict[] | undefined {
  try {
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line !== '');
    const verdicts = lines.map((line): unknown => JSON.parse(line));
    return verdicts.every(isVerdict) ? verdicts : undefined;
  } catch {
    return undefined;
  }
}
