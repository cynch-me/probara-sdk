/** The spans of kafkajs, against a broker that speaks the protocol of Kafka. */
import { Kafka, logLevel, type EachBatchPayload, type EachMessagePayload } from 'kafkajs';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startKafka } from '../../test/servers/kafka.js';
import { attribute, segmentsSent, tree, type SentSpan } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

async function open() {
  const broker = await startKafka();
  sdk.after(() => {
    broker.close();
  });
  const kafka = new Kafka({
    clientId: 'shop',
    brokers: [`127.0.0.1:${String(broker.port)}`],
    logLevel: logLevel.NOTHING,
    retry: { retries: 0 },
  });
  const producer = kafka.producer({ allowAutoTopicCreation: false });
  await producer.connect();
  sdk.after(() => producer.disconnect());
  const consume = async (config: {
    eachMessage?: (payload: EachMessagePayload) => Promise<void>;
    eachBatch?: (payload: EachBatchPayload) => Promise<void>;
  }) => {
    const consumer = kafka.consumer({ groupId: 'billing', heartbeatInterval: 1000 });
    await consumer.connect();
    sdk.after(() => consumer.disconnect());
    await consumer.subscribe({ topic: 'orders', fromBeginning: true });
    await consumer.run(config);
  };
  return { producer, consume };
}

const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);
type Linked = SentSpan & { links?: { span_id: string }[] };

describe('kafkajs', () => {
  it('hands the trace from who sends a message to who handles it', async () => {
    sdk.init();
    const { producer, consume } = await open();
    const message = { key: 'user:ada', value: 'secret payload', headers: { mine: 'kept' } };
    const [sent] = await inRequest(() => producer.send({ topic: 'orders', messages: [message] }));
    expect(sent).toMatchObject({ topicName: 'orders', errorCode: 0 });
    expect(message.headers).toEqual({ mine: 'kept' });
    const received = await new Promise<EachMessagePayload>((resolve) => {
      void consume({
        eachMessage: (payload) => {
          Probara.startSpan({ name: 'work', op: 'test' }, () => undefined);
          resolve(payload);
          return Promise.resolve();
        },
      });
    });
    expect(received.message.value?.toString()).toBe('secret payload');
    expect(received.message.headers?.['mine']?.toString()).toBe('kept');
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(tree(spans)).toEqual([
      'test request',
      '  queue.publish send orders',
      '    queue.process process orders',
      '      test work',
    ]);
    const send = spans.find(({ name }) => name === 'send orders');
    const process = spans.find(({ name }) => name === 'process orders') as Linked;
    expect(attribute(send, 'sentry.origin')).toBe('auto.queue.kafkajs.producer');
    expect(attribute(send, 'messaging.batch.message_count')).toBe(1);
    expect(attribute(process, 'sentry.origin')).toBe('auto.queue.kafkajs.consumer');
    expect(attribute(process, 'messaging.system')).toBe('kafka');
    expect(attribute(process, 'messaging.destination.name')).toBe('orders');
    expect(attribute(process, 'messaging.destination.partition.id')).toBe('0');
    expect(attribute(process, 'messaging.kafka.offset')).toBe('0');
    expect(attribute(process, 'messaging.consumer.group.name')).toBe('billing');
    expect(attribute(process, 'messaging.message.receive.latency')).toBeGreaterThanOrEqual(0);
    expect(process.links?.map((link) => link.span_id)).toEqual([send?.span_id]);
    expect(JSON.stringify(spans)).not.toMatch(/user:ada|secret/);
  });

  it('links a batch to each of its senders, and says which messages delete a key', async () => {
    sdk.init({ dataCollection: { queues: true } });
    const { producer, consume } = await open();
    await inRequest(() =>
      producer.sendBatch({
        topicMessages: [
          { topic: 'orders', messages: [{ value: 'one' }, { key: 'k', value: null }] },
          { topic: 'other', messages: [{ value: 'two' }] },
        ],
      }),
    );
    await new Promise<void>((resolve) => {
      void consume({
        eachBatch: ({ batch }) => {
          expect(batch.messages).toHaveLength(2);
          resolve();
          return Promise.resolve();
        },
      });
    });
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(tree(spans)).toEqual([
      'test request',
      '  queue.publish send orders',
      '  queue.publish send other',
      'queue.receive receive orders',
    ]);
    const receive = spans.find(({ name }) => name === 'receive orders') as Linked;
    const send = spans.find(({ name }) => name === 'send orders');
    expect(receive.trace_id).not.toBe(send?.trace_id);
    expect(receive.links?.map((link) => link.span_id)).toEqual([send?.span_id, send?.span_id]);
    expect(attribute(receive, 'messaging.batch.message_count')).toBe(2);
  });

  it('sends the key of a message, and whether it deletes it, when the app collects its queues', async () => {
    sdk.init({ dataCollection: { queues: true } });
    const { producer, consume } = await open();
    await producer.send({ topic: 'orders', messages: [{ key: 'k1', value: null }] });
    await new Promise<void>((resolve) => {
      void consume({
        eachMessage: () => {
          resolve();
          return Promise.resolve();
        },
      });
    });
    const [span] = await segmentsSent(sdk.ingest);
    expect(attribute(span, 'messaging.kafka.message.key')).toBe('k1');
    expect(attribute(span, 'messaging.kafka.message.tombstone')).toBe(true);
  });
});
