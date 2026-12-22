/** The spans of amqplib, against a broker that speaks its protocol. */
import amqplib from 'amqplib';
import callbacks from 'amqplib/callback_api';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startBroker } from '../../test/servers/amqp.js';
import { attribute, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

async function open() {
  const broker = await startBroker();
  const url = `amqp://app:hunter2@127.0.0.1:${String(broker.port)}`;
  sdk.after(() => {
    broker.close();
  });
  return { broker, url };
}

async function connect(url: string) {
  const connection = await amqplib.connect(url);
  connection.on('error', () => undefined);
  return connection;
}

const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);

describe('amqplib', () => {
  it('hands the trace from who publishes to who consumes', async () => {
    sdk.init();
    const { broker, url } = await open();
    const channel = await (await connect(url)).createChannel();
    await channel.assertQueue('orders');
    const received = new Promise<string>((resolve) => {
      void channel.consume('orders', (message) => {
        Probara.startSpan({ name: 'work', op: 'test' }, () => undefined);
        resolve(message?.content.toString() ?? '');
      });
    });
    const options = { headers: { mine: 'kept' } };
    expect(
      inRequest(() => channel.sendToQueue('orders', Buffer.from('secret payload'), options)),
    ).toBe(true);
    expect(await received).toBe('secret payload');
    expect(options).toEqual({ headers: { mine: 'kept' } });
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(tree(spans)).toEqual([
      'test request',
      '  queue.publish publish orders',
      '    queue.process process orders',
      '      test work',
    ]);
    const publish = spans.find(({ name }) => name === 'publish orders');
    const process = spans.find(({ name }) => name === 'process orders');
    expect(process?.is_segment).toBe(true);
    expect(attribute(publish, 'sentry.origin')).toBe('auto.queue.amqplib.publisher');
    expect(attribute(process, 'sentry.origin')).toBe('auto.queue.amqplib.consumer');
    for (const span of [publish, process]) {
      expect(attribute(span, 'messaging.system')).toBe('rabbitmq');
      expect(attribute(span, 'messaging.destination.name')).toBe('orders');
      expect(attribute(span, 'messaging.message.body.size')).toBe(14);
    }
    expect(broker.published[0]?.properties['headers']).toMatchObject({
      mine: 'kept',
      'sentry-trace': expect.stringContaining(publish?.span_id ?? '-') as unknown,
    });
    expect(JSON.stringify(spans)).not.toMatch(/secret|hunter2/);
  });

  it('waits for the confirmation of the broker, once a message', async () => {
    sdk.init();
    const { url } = await open();
    const channel = await (await connect(url)).createConfirmChannel();
    await inRequest(async () => {
      await new Promise<void>((resolve) => {
        channel.publish('events', 'user.created', Buffer.from('{}'), {}, () => {
          Probara.startSpan({ name: 'confirmed', op: 'test' }, () => undefined);
          resolve();
        });
      });
      channel.publish('events', 'user.deleted', Buffer.from('{}'));
      await channel.waitForConfirms();
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  queue.publish publish events',
      '  test confirmed',
      '  queue.publish publish events',
    ]);
    expect(
      attribute(
        spans.find(({ name }) => name === 'publish events'),
        'messaging.rabbitmq.destination.routing_key',
      ),
    ).toBe('user.created');
  });

  it('follows the callback API, and starts a trace for a message without one', async () => {
    sdk.init();
    const { broker, url } = await open();
    const channel = await new Promise<callbacks.Channel>((resolve, reject) => {
      callbacks.connect(url, (error: Error | null, connection) => {
        if (error !== null) reject(error);
        connection.on('error', () => undefined);
        connection.createChannel((_error, opened) => {
          resolve(opened);
        });
      });
    });
    const received = new Promise<void>((resolve) => {
      channel.assertQueue('orders', {}, () => {
        channel.consume(
          'orders',
          () => {
            resolve();
          },
          { noAck: true },
          () => {
            Probara.suppressTracing(() => channel.sendToQueue('orders', Buffer.from('x')));
          },
        );
      });
    });
    await received;
    expect(broker.published[0]?.properties['headers']).not.toHaveProperty('sentry-trace');
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual(['queue.process process orders']);
  });
});
