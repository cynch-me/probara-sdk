/** Messages sent and handled with amqplib. */
import type { Attributes, Client, Integration } from '@probara/error-core';
import { callSpan, followCallback, startCall, stopAll } from './calls.js';
import { instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';
import { handleMessage, messageCall, withTrace } from './messaging.js';

interface Message {
  content: Uint8Array;
  fields: { exchange?: unknown; routingKey?: unknown };
  properties: { headers?: Record<string, unknown>; messageId?: unknown };
}

type Publish = [
  exchange: string,
  routingKey: string,
  content: Uint8Array,
  options?: { headers?: Record<string, unknown>; messageId?: unknown } | null,
  confirmed?: AnyFunction,
];

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

function messageAttributes(
  size: number,
  exchange: unknown,
  routingKey: unknown,
  messageId: unknown,
): Attributes {
  return {
    'messaging.message.body.size': size,
    'messaging.message.id': textOf(messageId),
    'messaging.rabbitmq.destination.routing_key':
      textOf(exchange) === undefined ? undefined : textOf(routingKey),
  };
}

function publishCall([exchange, routingKey, content, options]: Publish) {
  return messageCall(
    {
      system: 'rabbitmq',
      origin: 'auto.queue.amqplib.publisher',
      name: textOf(exchange) ?? routingKey,
      attributes: messageAttributes(content.length, exchange, routingKey, options?.messageId),
    },
    'publish',
  );
}

function processCall(queue: unknown, { content, fields, properties }: Message) {
  return messageCall(
    {
      system: 'rabbitmq',
      origin: 'auto.queue.amqplib.consumer',
      name: String(queue),
      attributes: messageAttributes(
        content.length,
        fields.exchange,
        fields.routingKey,
        properties.messageId,
      ),
    },
    'process',
  );
}

function tracePublish(client: Client): (() => void)[] {
  /** A channel with confirmations publishes through the one without them. */
  let confirming = false;
  const publish = (
    original: AnyFunction,
    self: unknown,
    given: unknown[],
    isConfirmed: boolean,
  ): unknown => {
    const args = [...given] as Publish;
    const span = callSpan(client, () => publishCall(args));
    args[3] = { ...args[3], headers: withTrace(client, args[3]?.headers, span) };
    if (isConfirmed && (span !== undefined || typeof args[4] === 'function')) {
      args[4] = followCallback(client, span, args[4] ?? (() => undefined));
    }
    const run = (): unknown => Reflect.apply(original, self, args);
    if (span === undefined) return run();
    const sent = startCall(client, span, run);
    if (!isConfirmed) span.end();
    return sent;
  };
  return [
    onCall('amqplib.publish', (original, self, args) =>
      confirming ? Reflect.apply(original, self, args) : publish(original, self, args, false),
    ),
    onCall('amqplib.confirm', (original, self, args) => {
      confirming = true;
      try {
        return publish(original, self, args, true);
      } finally {
        confirming = false;
      }
    }),
  ];
}

function traceConsume(client: Client): () => void {
  return onCall('amqplib.consume', (original, self, given) => {
    const [queue, handle, ...rest] = given;
    if (typeof handle !== 'function') return Reflect.apply(original, self, given);
    const handler = function (this: unknown, message: Message | null) {
      const run = (): unknown => Reflect.apply(handle, this, [message]);
      return message === null
        ? run()
        : handleMessage(client, message.properties.headers, () => processCall(queue, message), run);
    };
    return Reflect.apply(original, self, [queue, handler, ...rest]);
  });
}

/**
 * Records the messages published and handled with amqplib, never what they say, and hands the trace
 * from one to the other. On by default while tracing is.
 */
export function amqplibIntegration(): Integration {
  return instrumentation('Amqplib', (client) =>
    stopAll([...tracePublish(client), traceConsume(client)]),
  );
}
