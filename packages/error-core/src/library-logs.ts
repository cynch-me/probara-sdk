/**
 * What the logs of the console and of logging libraries share: the message, template and values
 * made of the arguments of a call, and that sending them never reaches the app nor comes back.
 */
import type { Client } from './client.js';
import { getCurrentClient } from './current.js';
import { captureLog, type LogInput, type LogLevel } from './logs.js';
import { DEFAULT_NORMALIZE_DEPTH, normalize } from './normalize.js';

export const LOG_LEVELS: readonly LogLevel[] = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

/** What the SDK's own messages start with: they are never sent back to it. */
const OWN_PREFIX = '[probara]';

/** `%s` and the like, which a console replaces by the next argument. */
const SUBSTITUTION = /%[sdifocO]/;

export interface DescribedCall {
  message: string;
  attributes: Record<string, unknown>;
}

function parameters(values: readonly unknown[]): Record<string, unknown> {
  return Object.fromEntries(
    values.map((value, index) => [`sentry.message.parameter.${String(index)}`, value]),
  );
}

/** The fields of `log` but those of the library itself, `left`. */
export function ownFields(
  log: Readonly<Record<string, unknown>>,
  left: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(log).filter(([key]) => !left.includes(key)));
}

function isPlainObject(value: unknown): value is object {
  return Object.prototype.toString.call(value) === '[object Object]';
}

/** `args` as text, objects as JSON. */
function joined(args: readonly unknown[], plain: (value: unknown) => unknown): string {
  return args
    .map((arg) =>
      (typeof arg === 'object' && arg !== null) || typeof arg === 'function'
        ? JSON.stringify(plain(arg))
        : String(arg),
    )
    .join(' ');
}

/**
 * The message of a call with `args`, and as attributes the properties of an object given first, or
 * the template of a text given first, and the values that follow.
 */
export function describeCall(client: Client, args: readonly unknown[]): DescribedCall {
  const { normalizeDepth = DEFAULT_NORMALIZE_DEPTH } = client.telemetry.options;
  const plain = (value: unknown): unknown => normalize(value, normalizeDepth);
  const [first, ...rest] = args;
  const message = joined(args, plain);
  if (isPlainObject(first)) {
    const values = typeof rest[0] === 'string' ? rest.slice(1) : rest;
    const properties = plain(first);
    return {
      message,
      attributes: {
        ...(isPlainObject(properties) ? properties : {}),
        ...parameters(values.map(plain)),
      },
    };
  }
  if (typeof first !== 'string' || rest.length === 0 || SUBSTITUTION.test(first)) {
    return { message, attributes: {} };
  }
  return {
    message,
    attributes: {
      'sentry.message.template': [first, ...rest.map(() => '{}')].join(' '),
      ...parameters(rest.map(plain)),
    },
  };
}

let sending = false;

/**
 * Sends the log `describe` makes of a call to a logging library, unless it is one of the SDK or was
 * made while another was being sent, as by `beforeSendLog`. It never throws.
 */
export function sendLibraryLog(describe: (client: Client) => LogInput | undefined): void {
  const client = getCurrentClient();
  if (client === undefined || sending) return;
  sending = true;
  try {
    const input = describe(client);
    if (input !== undefined && !String(input.message).startsWith(OWN_PREFIX)) captureLog(input);
  } catch {
    // A value that cannot be read is no reason to break the app.
  } finally {
    sending = false;
  }
}
