/**
 * What the queues share: the span of a message being sent, the headers that carry its trace, and the
 * segment of a message being handled, in the trace of who sent it.
 */
import {
  BAGGAGE_HEADER,
  TRACEPARENT_HEADER,
  TRACE_HEADER,
  continueTrace,
  parseSentryTrace,
  startNewTrace,
  startSpan,
  traceHeaders,
  type Attributes,
  type Client,
  type RecordingSpan,
  type SpanLink,
} from '@probara/error-core';
import { currentClient } from '../sdk.js';
import type { CallDescription } from './calls.js';
import { attempt } from './lifecycle.js';

export interface Destination {
  /** The `messaging.system` of the queue. */
  system: string;
  origin: string;
  name: string;
  attributes?: Attributes;
}

type Operation = 'publish' | 'receive' | 'process';

const KINDS: Readonly<Record<Operation, string>> = {
  publish: 'producer',
  receive: 'consumer',
  process: 'consumer',
};

const TYPES: Readonly<Record<Operation, string>> = {
  publish: 'send',
  receive: 'receive',
  process: 'process',
};

/** A message sent, received or handled, as the queues of any library say it. */
export function messageCall(
  { system, origin, name, attributes }: Destination,
  operation: Operation,
  verb: string = operation,
): CallDescription {
  return {
    name: `${verb} ${name}`,
    op: `queue.${operation}`,
    attributes: {
      'sentry.origin': origin,
      'sentry.kind': KINDS[operation],
      'messaging.system': system,
      'messaging.destination.name': name,
      'messaging.operation.name': verb,
      'messaging.operation.type': TYPES[operation],
      ...attributes,
    },
  };
}

type Headers = Readonly<Record<string, unknown>>;

/** The text of an id, a name or a key, when it is one. */
export function textOf(value: unknown): string | undefined {
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
  const isText =
    typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint';
  return isText ? String(value) : undefined;
}

/** The text of a header, which some libraries hand over as bytes or in a list. */
function headerText(headers: Headers | null | undefined, name: string): string | undefined {
  const value = headers?.[name];
  const first: unknown = Array.isArray(value) ? value[0] : value;
  if (first instanceof Uint8Array) return Buffer.from(first).toString('utf8');
  return typeof first === 'string' ? first : undefined;
}

/** `headers` with those that carry the trace of `span`, or of the scope without one. */
export function withTrace(
  client: Client,
  headers: Headers | null | undefined,
  span: RecordingSpan | undefined,
): Record<string, unknown> {
  const own = { ...headers };
  const baggage = headerText(headers, BAGGAGE_HEADER);
  const added = attempt(() =>
    traceHeaders(client, { sentryTrace: headerText(headers, TRACE_HEADER), baggage }, span),
  );
  for (const [name, value] of Object.entries(added ?? {}) as [string, string][]) {
    if (name === TRACEPARENT_HEADER && own[name] !== undefined) continue;
    own[name] = name === BAGGAGE_HEADER && baggage !== undefined ? `${baggage},${value}` : value;
  }
  return own;
}

/** A link to the span that sent the message with `headers`, when they name one. */
export function linkTo(headers: Headers | null | undefined): SpanLink | undefined {
  const sender = parseSentryTrace(headerText(headers, TRACE_HEADER));
  if (sender?.spanId === undefined) return undefined;
  const traceFlags = sender.sampled === true ? 1 : 0;
  return { context: { traceId: sender.traceId, spanId: sender.spanId, traceFlags } };
}

/** Handles one message as a segment that goes on with the trace of its sender. */
export function handleMessage(
  client: Client,
  headers: Headers | null | undefined,
  describe: () => CallDescription,
  run: () => unknown,
): unknown {
  const call = currentClient() === client ? attempt(describe) : undefined;
  if (call === undefined) return run();
  const link = linkTo(headers);
  const links = link === undefined ? [] : [link];
  return continueTrace(
    {
      sentryTrace: headerText(headers, TRACE_HEADER),
      baggage: headerText(headers, BAGGAGE_HEADER),
      traceparent: headerText(headers, TRACEPARENT_HEADER),
    },
    () => startSpan({ ...call, links, forceTransaction: true }, run),
  );
}

/** Handles many messages at once as a segment of a trace of its own, linked to those of their senders. */
export function handleBatch(
  client: Client,
  messages: readonly { headers?: Headers | null }[],
  describe: () => CallDescription,
  run: () => unknown,
): unknown {
  const call = currentClient() === client ? attempt(describe) : undefined;
  if (call === undefined) return run();
  const links = messages.flatMap(({ headers }) => linkTo(headers) ?? []);
  return startNewTrace(() => startSpan({ ...call, links, forceTransaction: true }, run));
}
