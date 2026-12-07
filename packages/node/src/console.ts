import { format } from 'node:util';
import type { Integration, Level } from '@probara/error-core';
import { currentClient } from './sdk.js';

type ConsoleLevel = 'debug' | 'info' | 'warn' | 'error' | 'log' | 'assert' | 'trace';

const LEVELS: Record<ConsoleLevel, Level> = {
  debug: 'debug',
  info: 'info',
  warn: 'warning',
  error: 'error',
  log: 'info',
  assert: 'error',
  trace: 'debug',
};

/** The SDK's own messages, never sent back to it. */
const OWN_PREFIX = '[probara]';

/**
 * Sends console calls of `levels` (`log`, `info`, `warn`, `error`, `debug`, `assert` and
 * `trace` unless given) as message events, with `logger: 'console'` and the arguments in
 * `extra.arguments`; a failed `console.assert` only. The console still prints them.
 */
export function captureConsoleIntegration(
  options: { levels?: readonly ConsoleLevel[] } = {},
): Integration {
  const levels = options.levels ?? (Object.keys(LEVELS) as ConsoleLevel[]);
  return {
    name: 'CaptureConsole',
    setup(client) {
      const target = console as unknown as Record<ConsoleLevel, (...args: unknown[]) => void>;
      for (const level of levels) {
        const original = target[level];
        if (typeof original !== 'function') continue;
        target[level] = function (this: unknown, ...args: unknown[]): void {
          original.apply(this, args);
          if (currentClient() !== client) return;
          const shown = level === 'assert' ? args.slice(1) : args;
          if (level === 'assert' && args[0] !== false && args[0] !== undefined) return;
          const message =
            level === 'assert'
              ? `Assertion failed: ${shown.length === 0 ? 'console.assert' : format(...shown)}`
              : format(...shown);
          if (message.startsWith(OWN_PREFIX)) return;
          client.captureEvent({
            message,
            level: LEVELS[level],
            logger: 'console',
            extra: { arguments: shown.map((arg) => (typeof arg === 'string' ? arg : format(arg))) },
          });
        };
      }
    },
  };
}
