/** Sends the logs of the console and of Winston. */
import {
  LOG_LEVELS,
  ownFields,
  sendLibraryLog,
  watchConsole,
  type ConsoleLogLevel,
  type Integration,
  type LogLevel,
} from '@probara/error-core';
import { instrumentation } from './lifecycle.js';

export interface ConsoleLoggingOptions {
  /** The methods whose calls are sent: all of them unless given; `assert` only when it fails. */
  levels?: readonly ConsoleLogLevel[];
}

/** Sends the calls of the console as logs; it still prints them. Off unless added to `integrations`. */
export function consoleLoggingIntegration(options: ConsoleLoggingOptions = {}): Integration {
  return instrumentation('ConsoleLogs', (client) => watchConsole(client, options.levels));
}

export interface WinstonTransportOptions {
  /** The levels sent, once named as ours: all unless given. */
  levels?: readonly LogLevel[];
  /** Ours for each level of the app's own: `info` for those left out. */
  customLevelMap?: Readonly<Record<string, LogLevel>>;
}

/** The levels of npm and syslog, which Winston has. */
const WINSTON_LEVELS: Readonly<Record<string, LogLevel>> = {
  silly: 'trace',
  debug: 'debug',
  verbose: 'debug',
  http: 'debug',
  info: 'info',
  notice: 'info',
  warn: 'warn',
  warning: 'warn',
  error: 'error',
  emerg: 'fatal',
  alert: 'fatal',
  crit: 'fatal',
};

/** Where Winston keeps the level of a log, whatever its format makes of it. */
const LEVEL = Symbol.for('level');

type WinstonTransport = new (options?: unknown) => {
  emit(event: string, info: unknown): unknown;
};

/**
 * The transport that sends what a logger of Winston 3 logs, made of the class of
 * `winston-transport`: `new (createProbaraWinstonTransport(Transport))()`.
 */
export function createProbaraWinstonTransport<T extends new (options?: never) => object>(
  Transport: T,
  options: WinstonTransportOptions = {},
): T {
  const levels = options.levels ?? LOG_LEVELS;
  class ProbaraTransport extends (Transport as unknown as WinstonTransport) {
    log(info: Record<string | symbol, unknown>, done?: () => void): void {
      setImmediate(() => {
        this.emit('logged', info);
      });
      sendLibraryLog(() => {
        const { message } = info;
        const own = String(info[LEVEL]);
        const level = options.customLevelMap?.[own] ?? WINSTON_LEVELS[own] ?? 'info';
        if (!levels.includes(level)) return undefined;
        return {
          level,
          message:
            typeof message === 'string'
              ? message
              : message === undefined
                ? ''
                : JSON.stringify(message),
          attributes: {
            ...ownFields(info, ['level', 'message', 'timestamp']),
            'sentry.origin': 'auto.log.winston',
          },
        };
      });
      done?.();
    }
  }
  return ProbaraTransport as unknown as T;
}
