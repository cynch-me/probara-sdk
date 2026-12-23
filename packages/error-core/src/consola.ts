/** A reporter that sends what Consola logs. */
import { LOG_LEVELS, describeCall, ownFields, sendLibraryLog } from './library-logs.js';
import type { LogLevel } from './logs.js';
import { DEFAULT_NORMALIZE_DEPTH, normalize } from './normalize.js';

/** A log as Consola 3 hands it to its reporters; other properties are the app's own. */
export interface ConsolaLog {
  type?: string;
  level?: number | null;
  tag?: string;
  args?: unknown[];
  message?: string;
  date?: Date;
  [property: string]: unknown;
}

export interface ConsolaReporterOptions {
  /** The levels sent: all unless given. */
  levels?: readonly LogLevel[];
}

export interface ConsolaReporter {
  log(log: ConsolaLog): void;
}

const BY_TYPE: Readonly<Record<string, LogLevel>> = {
  silent: 'trace',
  trace: 'trace',
  debug: 'debug',
  verbose: 'debug',
  log: 'info',
  info: 'info',
  success: 'info',
  ready: 'info',
  start: 'info',
  box: 'info',
  notice: 'info',
  warn: 'warn',
  fail: 'error',
  error: 'error',
  fatal: 'fatal',
  critical: 'fatal',
};

const KNOWN_FIELDS = ['type', 'level', 'tag', 'args', 'message', 'date'];

/** The levels of the types an app defines, by their number. */
const BY_NUMBER: readonly LogLevel[] = ['fatal', 'warn', 'info', 'info', 'debug', 'trace'];

/**
 * Sends the logs of Consola 3: `consola.addReporter(createConsolaReporter())`. The other reporters
 * still print them.
 */
export function createConsolaReporter(options: ConsolaReporterOptions = {}): ConsolaReporter {
  const levels = options.levels ?? LOG_LEVELS;
  return {
    log(log) {
      sendLibraryLog((client) => {
        const { type, level: number, tag, args = [], message } = log;
        const level = BY_TYPE[type ?? ''] ?? BY_NUMBER[number ?? -1] ?? 'info';
        if (!levels.includes(level)) return undefined;
        const { normalizeDepth = DEFAULT_NORMALIZE_DEPTH } = client.telemetry.options;
        const call = describeCall(client, args);
        return {
          level,
          message: call.message === '' ? (message ?? '') : call.message,
          attributes: {
            ...(normalize(ownFields(log, KNOWN_FIELDS), normalizeDepth) as Record<string, unknown>),
            'sentry.origin': 'auto.log.consola',
            ...(tag === undefined || tag === '' ? {} : { 'consola.tag': tag }),
            ...(type === undefined || type === '' ? {} : { 'consola.type': type }),
            // The level of `verbose` and `silent` is infinite, which has no form on the wire.
            ...(Number.isFinite(number) ? { 'consola.level': number } : {}),
            ...call.attributes,
          },
        };
      });
    },
  };
}
