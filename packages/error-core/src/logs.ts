import { attributesSize, type Attributes } from './attributes.js';
import type { Buffer } from './buffer.js';
import type { Client } from './client.js';
import { getCurrentClient } from './current.js';
import type { Scope } from './scope.js';
import { createSignalBuffer, recordDropped } from './signals.js';
import { commonAttributes, nextSequence, overlaid, wireAttributes } from './telemetry.js';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/** A log as `beforeSendLog` sees it. */
export interface Log {
  level: LogLevel;
  message: string;
  /** Values that are no text, number, boolean nor list of them are sent as JSON. */
  attributes: Record<string, unknown>;
  /** From 1 to 24, as OpenTelemetry's. */
  severityNumber: number;
}

export interface LogInput {
  level: LogLevel;
  message: string | FormattedMessage;
  attributes?: Record<string, unknown> | undefined;
  /** That of the level unless given. */
  severityNumber?: number;
  /** The scope whose user, attributes and trace the log gets; the current one unless given. */
  scope?: Scope | undefined;
}

const SEVERITIES: Readonly<Record<LogLevel, number>> = {
  trace: 1,
  debug: 5,
  info: 9,
  warn: 13,
  error: 17,
  fatal: 21,
};

const LIMITS = { maxItems: 100, maxBytes: 800_000, maxQueued: 1000 };

/** A message that keeps the text and the values it was made of, so that logs group by the first. */
export class FormattedMessage {
  readonly template: string;
  readonly parameters: readonly unknown[];
  readonly #text: string;

  constructor(strings: readonly string[], parameters: readonly unknown[]) {
    this.template = strings.map((text) => text.replaceAll('%', '%%')).join('%s');
    this.parameters = parameters;
    this.#text = strings
      .map((text, index) => (index === 0 ? text : `${String(parameters[index - 1])}${text}`))
      .join('');
  }

  toString(): string {
    return this.#text;
  }
}

const buffers = /* @__PURE__ */ new WeakMap<Client, Buffer<unknown>>();

function bufferOf(client: Client): Buffer<unknown> {
  let buffer = buffers.get(client);
  if (buffer === undefined) {
    buffer = createSignalBuffer(client, 'log', LIMITS);
    buffers.set(client, buffer);
  }
  return buffer;
}

function templateAttributes(message: string | FormattedMessage): Record<string, unknown> {
  if (!(message instanceof FormattedMessage) || message.parameters.length === 0) return {};
  const out: Record<string, unknown> = { 'sentry.message.template': message.template };
  for (const [index, parameter] of message.parameters.entries()) {
    out[`sentry.message.parameter.${String(index)}`] = parameter;
  }
  return out;
}

function capture(client: Client, input: LogInput): void {
  const host = client.telemetry;
  const { options, scopes } = host;
  const scope = input.scope ?? client.scope;
  const timestamp = host.timestamp();
  const { trace_id: traceId, span_id: spanId } = scopes.traceContext(scope);
  const inSpan = scopes.activeSpan(scope)?.spanContext().traceFlags === 1;
  const attributes = overlaid(
    {
      ...commonAttributes(host, scope),
      ...options.telemetryAttributes?.(),
      'sentry.trace.parent_span_id': inSpan ? spanId : undefined,
      'sentry.timestamp.sequence': nextSequence(client, timestamp),
    },
    { ...templateAttributes(input.message), ...input.attributes } as Attributes,
  );
  let log: Log = {
    level: input.level,
    message: String(input.message),
    attributes,
    severityNumber: input.severityNumber ?? SEVERITIES[input.level],
  };
  const sizeOf = ({ message, attributes: own }: Log): number =>
    Math.max(1, message.length + attributesSize(wireAttributes(host, own as Attributes, true)));
  if (options.beforeSendLog !== undefined) {
    let changed: Log | null;
    try {
      changed = options.beforeSendLog(log);
    } catch {
      recordDropped(host, 'log', 'callback_error', sizeOf(log));
      return;
    }
    if (changed === null) {
      recordDropped(host, 'log', 'before_send', sizeOf(log));
      return;
    }
    log = changed;
  }
  const body = host.clean(log.message);
  const typed = wireAttributes(host, log.attributes as Attributes, true);
  bufferOf(client).add({
    value: {
      timestamp,
      level: log.level,
      body,
      trace_id: traceId,
      severity_number: log.severityNumber,
      attributes: typed,
    },
    size: Math.max(1, body.length + attributesSize(typed)),
  });
}

/** Sends a log, as the methods of `logger` do. */
export function captureLog(input: LogInput): void {
  const client = getCurrentClient();
  if (client === undefined) return;
  try {
    capture(client, input);
  } catch {
    recordDropped(client.telemetry, 'log', 'internal_sdk_error', 1);
  }
}

export type LogMethod = (
  message: string | FormattedMessage,
  attributes?: Record<string, unknown>,
  options?: { scope?: Scope },
) => void;

export type Logger = Readonly<Record<LogLevel, LogMethod>> & {
  /** Makes a message of a template literal, which keeps its values as attributes. */
  fmt(strings: TemplateStringsArray, ...values: unknown[]): FormattedMessage;
};

function method(level: LogLevel): LogMethod {
  return (message, attributes, options) => {
    captureLog({ level, message, attributes, scope: options?.scope });
  };
}

export const logger: Logger = /* @__PURE__ */ Object.freeze({
  trace: /* @__PURE__ */ method('trace'),
  debug: /* @__PURE__ */ method('debug'),
  info: /* @__PURE__ */ method('info'),
  warn: /* @__PURE__ */ method('warn'),
  error: /* @__PURE__ */ method('error'),
  fatal: /* @__PURE__ */ method('fatal'),
  fmt: (strings: TemplateStringsArray, ...values: unknown[]) =>
    new FormattedMessage(strings, values),
});
