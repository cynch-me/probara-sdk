/** Sends what Pino logs, and the errors of the levels asked for as events. */
import { tracingChannel } from 'node:diagnostics_channel';
import {
  LOG_LEVELS,
  ownFields,
  sendLibraryLog,
  type Client,
  type Integration,
  type Level,
  type LogLevel,
} from '@probara/error-core';
import { currentClient } from '../sdk.js';
import { attempt, instrumentation } from './lifecycle.js';
import { onCall } from './load.js';

export interface PinoIntegrationOptions {
  /** Follows every logger but those of `untrackLogger`; `false`, only those of `trackLogger`. */
  autoInstrument?: boolean;
  log?: {
    /** The levels sent as logs: all unless given. */
    levels?: readonly LogLevel[];
  };
  error?: {
    /** The levels also sent as events: none unless given. */
    levels?: readonly LogLevel[];
    /** Whether those events count as handled errors: they do unless false. */
    handled?: boolean;
  };
}

const TRACKED = Symbol.for('probara.pino.tracked');
const ORIGIN = 'auto.log.pino';

const PINO_FIELDS = ['level', 'time', 'pid', 'hostname'];

interface PinoLogger {
  levels?: { labels?: Record<number, string | undefined> };
  [TRACKED]?: boolean;
  [key: symbol]: unknown;
}

const EVENT_LEVELS: Readonly<Record<LogLevel, Level>> = {
  trace: 'debug',
  debug: 'debug',
  info: 'info',
  warn: 'warning',
  error: 'error',
  fatal: 'fatal',
};

/** The level of `number`: that of its name, or the nearest below for a level of the app's own. */
function levelOf(logger: PinoLogger, number: number): LogLevel {
  const label = logger.levels?.labels?.[number];
  const known = LOG_LEVELS.find((level) => level === label);
  if (known !== undefined) return known;
  const step = Math.floor(number / 10) - 1;
  return LOG_LEVELS[Math.min(Math.max(step, 0), LOG_LEVELS.length - 1)] ?? 'info';
}

/** The name `logger`, or the one it is a child of, gives a field: under a symbol of Pino's own. */
function fieldName(logger: PinoLogger, symbol: string, usual: string): string {
  let holder: PinoLogger | null = logger;
  while (holder !== null) {
    const key = Object.getOwnPropertySymbols(holder).find((own) => own.description === symbol);
    const name = key === undefined ? undefined : holder[key];
    if (typeof name === 'string') return name;
    holder = Object.getPrototypeOf(holder) as PinoLogger | null;
  }
  return usual;
}

interface Written {
  logger: PinoLogger;
  /** What the logger was called with, before its serializers and redaction. */
  given: Record<string, unknown>;
  message: string | undefined;
  number: number;
  line: string;
}

function follow(client: Client, options: PinoIntegrationOptions, written: Written): void {
  const { logger, given, number } = written;
  const followed = logger[TRACKED] ?? options.autoInstrument !== false;
  if (!followed || currentClient() !== client) return;
  const level = levelOf(logger, number);
  const asLog = (options.log?.levels ?? LOG_LEVELS).includes(level);
  const asEvent = options.error?.levels?.includes(level) === true;
  if (!asLog && !asEvent) return;
  const fields = ownFields(JSON.parse(written.line) as Record<string, unknown>, PINO_FIELDS);
  const messageKey = fieldName(logger, 'pino.messageKey', 'msg');
  const said = written.message ?? fields[messageKey];
  const message = typeof said === 'string' ? said : said === undefined ? '' : JSON.stringify(said);
  if (asLog) {
    sendLibraryLog(() => ({
      level,
      message,
      attributes: { ...fields, 'sentry.origin': ORIGIN, 'pino.logger.level': number },
    }));
  }
  if (!asEvent) return;
  const errorKey = fieldName(logger, 'pino.errorKey', 'err');
  const context = ownFields(fields, [errorKey, messageKey]);
  client.withScope((scope) => {
    scope.setLevel(EVENT_LEVELS[level]);
    scope.setContext('pino', message === '' ? context : { ...context, [messageKey]: message });
    scope.addEventProcessor((event) => ({ ...event, logger: 'pino' }));
    const error = given[errorKey];
    const mechanism = { type: ORIGIN, handled: options.error?.handled !== false };
    if (error) client.captureException(error, { mechanism });
    else client.captureMessage(message, EVENT_LEVELS[level], { mechanism });
  });
}

/** Follows the versions of Pino that publish their logs, and changes those before. */
function followPino(client: Client, options: PinoIntegrationOptions): () => void {
  let following = false;
  const written = (logger: unknown, args: ArrayLike<unknown>, line: unknown): void => {
    // A log made while another is followed, as by an event processor, would never end.
    if (following) return;
    following = true;
    attempt(() => {
      follow(client, options, {
        logger: logger as PinoLogger,
        given: (args[0] ?? {}) as Record<string, unknown>,
        message: args[1] as string | undefined,
        number: args[2] as number,
        line: line as string,
      });
    });
    following = false;
  };
  const channel = tracingChannel<unknown, object>('pino_asJson');
  const ignore = (): void => undefined;
  const listeners = {
    start: ignore,
    end: (context: object) => {
      const {
        instance,
        arguments: args,
        result,
      } = context as { instance: unknown; arguments: ArrayLike<unknown>; result?: unknown };
      written(instance, args, result);
    },
    asyncStart: ignore,
    asyncEnd: ignore,
    error: ignore,
  };
  channel.subscribe(listeners);
  const stop = onCall('pino.asJson', (original, self, args) => {
    const line = Reflect.apply(original, self, args);
    written(self, args, line);
    return line;
  });
  return () => {
    stop();
    channel.unsubscribe(listeners);
  };
}

function track(logger: object, tracked: boolean): void {
  attempt(() => {
    (logger as PinoLogger)[TRACKED] = tracked;
  });
}

/**
 * Sends the logs of Pino 8 and later, with the fields it writes, as it redacts them. Off unless
 * added to `integrations`.
 */
export const pinoIntegration = /* @__PURE__ */ Object.assign(
  (options: PinoIntegrationOptions = {}): Integration =>
    instrumentation('Pino', (client) => followPino(client, options)),
  {
    /** Follows `logger` and its children, with `autoInstrument: false` too. */
    trackLogger(logger: object): void {
      track(logger, true);
    },
    /** Leaves `logger` and its children out. */
    untrackLogger(logger: object): void {
      track(logger, false);
    },
  },
);
