/** Messages sent and handled with kafkajs. */
import type { Attributes, Client, Integration } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import { callSpan, failCall, followPromise, inside, isPromiseLike, stopAll } from './calls.js';
import { instrumentation } from './lifecycle.js';
import { onCall } from './load.js';
import { observe } from './promises.js';
import { handleBatch, handleMessage, messageCall, textOf, withTrace } from './messaging.js';

interface Message {
  key?: unknown;
  value?: unknown;
  headers?: Record<string, unknown>;
  offset?: unknown;
  timestamp?: unknown;
}

interface TopicMessages {
  topic: string;
  messages: readonly Message[];
}

interface MessagePayload {
  topic: string;
  partition: unknown;
  message: Message;
}

interface BatchPayload {
  batch: { topic: string; partition: unknown; messages: readonly Message[] };
}

interface RunConfig {
  eachMessage?: unknown;
  eachBatch?: unknown;
}

/** What a consumer was created with. */
export interface KafkaConsumer {
  groupId?: unknown;
}

function sendCall({ topic, messages }: TopicMessages) {
  return messageCall(
    {
      system: 'kafka',
      origin: 'auto.queue.kafkajs.producer',
      name: topic,
      attributes: { 'messaging.batch.message_count': messages.length },
    },
    'publish',
    'send',
  );
}

/** Sends each topic in a span of its own, with the trace in the headers of its messages. */
function traceSend(
  client: Client,
  topics: readonly TopicMessages[],
  send: (topics: TopicMessages[]) => unknown,
): unknown {
  const spans = topics.map((topic) => callSpan(client, () => sendCall(topic)));
  const carried = topics.map((topic, index) => ({
    ...topic,
    messages: topic.messages.map((message) => ({
      ...message,
      headers: withTrace(client, message.headers, spans[index]),
    })),
  }));
  const [first, ...others] = spans;
  const run = (): unknown => send(carried);
  if (first === undefined) return run();
  if (others.length === 0) return followPromise(client, first, run);
  const settle = (error?: unknown): void => {
    for (const span of spans) {
      if (error === undefined) span?.end();
      else if (span !== undefined) failCall(span, error);
    }
  };
  let sent: unknown;
  try {
    sent = inside(client, first, run);
  } catch (error) {
    settle(error);
    throw error;
  }
  if (isPromiseLike(sent)) {
    return observe(
      sent,
      () => {
        settle();
      },
      settle,
    );
  }
  settle();
  return sent;
}

function traceSends(client: Client): (() => void)[] {
  const traced = (topics: TopicMessages[], send: (topics: TopicMessages[]) => unknown) =>
    currentClient() === client ? traceSend(client, topics, send) : send(topics);
  return [
    onCall('kafkajs.send', (original, self, args) => {
      const topics = args.slice(0, 1);
      return isListOfTopics(topics)
        ? traced(topics, (carried) => Reflect.apply(original, self, carried))
        : Reflect.apply(original, self, args);
    }),
    onCall('kafkajs.sendBatch', (original, self, args) => {
      const batch = args[0] as { topicMessages?: unknown };
      const { topicMessages } = batch;
      return isListOfTopics(topicMessages)
        ? traced(topicMessages, (topics) =>
            Reflect.apply(original, self, [{ ...batch, topicMessages: topics }]),
          )
        : Reflect.apply(original, self, args);
    }),
  ];
}

const isListOfTopics = (value: unknown): value is TopicMessages[] =>
  Array.isArray(value) &&
  value.every((one) => Array.isArray((one as Partial<TopicMessages> | null)?.messages));

const sizeOf = (value: unknown): number | undefined =>
  value instanceof Uint8Array ? value.length : undefined;

function messageAttributes(client: Client, message: Message): Attributes {
  const sentAt = Number(message.timestamp);
  return {
    'messaging.kafka.offset': textOf(message.offset),
    'messaging.message.body.size': sizeOf(message.value),
    'messaging.message.receive.latency': sentAt > 0 ? Math.max(Date.now() - sentAt, 0) : undefined,
    'messaging.kafka.message.key': client.telemetry.dataCollection.queues
      ? textOf(message.key)
      : undefined,
    'messaging.kafka.message.tombstone': message.value === null ? true : undefined,
  };
}

function consumed(topic: string, partition: unknown, { groupId }: KafkaConsumer, own: Attributes) {
  return {
    system: 'kafka',
    origin: 'auto.queue.kafkajs.consumer',
    name: topic,
    attributes: {
      'messaging.destination.partition.id': textOf(partition),
      'messaging.consumer.group.name': textOf(groupId),
      ...own,
    },
  };
}

function traceRun(client: Client): () => void {
  return onCall('kafkajs.run', (original, self, args) => {
    const consumer = self as KafkaConsumer;
    const config = args[0] as RunConfig | undefined;
    const { eachMessage, eachBatch } = config ?? {};
    const traced: RunConfig = { ...config };
    if (typeof eachMessage === 'function') {
      traced.eachMessage = function (this: unknown, payload: MessagePayload) {
        const { topic, partition, message } = payload;
        return handleMessage(
          client,
          message.headers,
          () =>
            messageCall(
              consumed(topic, partition, consumer, messageAttributes(client, message)),
              'process',
            ),
          () => Reflect.apply(eachMessage, this, [payload]),
        );
      };
    }
    if (typeof eachBatch === 'function') {
      traced.eachBatch = function (this: unknown, payload: BatchPayload) {
        const { topic, partition, messages } = payload.batch;
        return handleBatch(
          client,
          messages,
          () =>
            messageCall(
              consumed(topic, partition, consumer, {
                'messaging.batch.message_count': messages.length,
              }),
              'receive',
            ),
          () => Reflect.apply(eachBatch, this, [payload]),
        );
      };
    }
    return Reflect.apply(original, undefined, config === undefined ? [] : [traced]);
  });
}

/**
 * Records the messages sent and handled with kafkajs, never what they say, and hands the trace from
 * one to the other. On by default while tracing is.
 */
export function kafkajsIntegration(): Integration {
  return instrumentation('Kafkajs', (client) => stopAll([...traceSends(client), traceRun(client)]));
}
