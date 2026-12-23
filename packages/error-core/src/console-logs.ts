/** Sends the calls of the page's or process's console as logs. */
import type { Client } from './client.js';
import { getCurrentClient } from './current.js';
import { describeCall, sendLibraryLog } from './library-logs.js';
import type { LogInput, LogLevel } from './logs.js';

export type ConsoleLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'log' | 'assert';

type ConsoleMethod = (this: unknown, ...args: unknown[]) => unknown;

const LEVELS: Readonly<Record<ConsoleLogLevel, LogLevel>> = {
  trace: 'trace',
  debug: 'debug',
  info: 'info',
  warn: 'warn',
  error: 'error',
  log: 'info',
  assert: 'error',
};

/** `console.log` is one above `console.info`, which has the same level. */
const LOG_SEVERITY = 10;

const ORIGIN = { 'sentry.origin': 'auto.log.console' };

/** The method each of our wrappers stands for, so that starting again never wraps one twice. */
const wrapped = /* @__PURE__ */ new WeakMap<ConsoleMethod, ConsoleMethod>();

function logOf(
  client: Client,
  method: ConsoleLogLevel,
  args: readonly unknown[],
): LogInput | undefined {
  const level = LEVELS[method];
  if (method === 'assert') {
    if (args[0]) return undefined;
    const { message } = describeCall(client, args.slice(1));
    return {
      level,
      message: args.length > 1 ? `Assertion failed: ${message}` : 'Assertion failed',
      attributes: ORIGIN,
    };
  }
  const { message, attributes } = describeCall(client, args);
  return {
    level,
    message,
    attributes: { ...ORIGIN, ...attributes },
    ...(method === 'log' ? { severityNumber: LOG_SEVERITY } : {}),
  };
}

/** Sends the calls of `levels`, all unless given, while `client` runs; returns what stops it. */
export function watchConsole(
  client: Client,
  levels: readonly ConsoleLogLevel[] = Object.keys(LEVELS) as ConsoleLogLevel[],
): () => void {
  const { console: target } = globalThis as unknown as {
    console: Record<string, ConsoleMethod | undefined>;
  };
  const stops: (() => void)[] = [];
  let active = true;
  for (const method of levels) {
    const current = target[method];
    if (typeof current !== 'function') continue;
    const original = wrapped.get(current) ?? current;
    const wrapper: ConsoleMethod = function (...args) {
      if (active && getCurrentClient() === client) {
        sendLibraryLog(() => logOf(client, method, args));
      }
      return Reflect.apply(original, this, args);
    };
    wrapped.set(wrapper, original);
    try {
      target[method] = wrapper;
    } catch {
      // A frozen console stays as it is.
      continue;
    }
    stops.push(() => {
      if (target[method] === wrapper) target[method] = original;
    });
  }
  return () => {
    active = false;
    for (const stop of stops) stop();
  };
}
