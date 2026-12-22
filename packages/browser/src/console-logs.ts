/** Sends the page's console as logs, besides the breadcrumbs the shared capture makes of it. */
import { watchConsole, type ConsoleLogLevel, type Integration } from '@probara/error-core';
import { listenToPage } from './page-listeners.js';

export interface ConsoleLoggingOptions {
  /** The methods whose calls are sent: all of them unless given; `assert` only when it fails. */
  levels?: readonly ConsoleLogLevel[];
}

/** Sends the calls of the console as logs; it still prints them. Off unless added to `integrations`. */
export function consoleLoggingIntegration(options: ConsoleLoggingOptions = {}): Integration {
  return {
    name: 'ConsoleLogs',
    setup(client) {
      // Now and not in `start`: under the wrapper of the capture, which reads its caller's stack.
      const stop = watchConsole(client, options.levels);
      listenToPage(client, { start: () => undefined, stop });
    },
  };
}
