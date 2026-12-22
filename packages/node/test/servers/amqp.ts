/** The minimum of a broker of AMQP 0-9-1, with the frames amqplib itself encodes: queues kept in memory. */
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { serveTcp, type FakeServer } from './tcp.js';

interface Definitions {
  encodeMethod(id: number, channel: number, fields: object): Buffer;
  encodeProperties(id: number, channel: number, size: number, fields: object): Buffer;
  decode(id: number, payload: Buffer): Record<string, unknown>;
  [method: string]: unknown;
}

const load = createRequire(import.meta.url);
const defs = load(join(dirname(load.resolve('amqplib')), 'lib/defs.js')) as Definitions;
const id = (name: string): number => defs[name] as number;

const METHOD = 1;
const HEADERS = 2;
const BODY = 3;
const FRAME_END = 0xce;
const GREETING_BYTES = 8;

interface Message {
  exchange: string;
  routingKey: string;
  properties: Record<string, unknown>;
  body: Buffer[];
  size: number;
}

export interface FakeBroker extends FakeServer {
  published: Message[];
}

export async function startBroker(): Promise<FakeBroker> {
  const published: Message[] = [];
  const consumers = new Map<string, (message: Message) => void>();
  const deliver = (message: Message): void => {
    published.push(message);
    consumers.get(message.routingKey)?.(message);
  };
  const server = await serveTcp((socket: Socket) => {
    let greeted = false;
    let confirms = false;
    let tag = 0;
    let deliveries = 0;
    let receiving: Message | undefined;
    const send = (channel: number, method: string, fields: object = {}): void => {
      socket.write(defs.encodeMethod(id(method), channel, fields));
    };
    const deliverTo = (channel: number) => (message: Message) => {
      const body = Buffer.concat(message.body);
      const frame = Buffer.alloc(body.length + 8);
      frame[0] = BODY;
      frame.writeUInt16BE(channel, 1);
      frame.writeUInt32BE(body.length, 3);
      body.copy(frame, 7);
      frame[frame.length - 1] = FRAME_END;
      const { exchange, routingKey } = message;
      send(channel, 'BasicDeliver', {
        consumerTag: 'consumer',
        deliveryTag: ++deliveries,
        redelivered: false,
        exchange,
        routingKey,
      });
      socket.write(
        defs.encodeProperties(id('BasicProperties'), channel, body.length, message.properties),
      );
      socket.write(frame);
    };
    const complete = (channel: number): void => {
      if (receiving === undefined) return;
      const received = receiving.body.reduce((total, part) => total + part.length, 0);
      if (received < receiving.size) return;
      const message = receiving;
      receiving = undefined;
      if (confirms) send(channel, 'BasicAck', { deliveryTag: ++tag, multiple: false });
      deliver(message);
    };
    const methods: Record<number, (channel: number, fields: Record<string, unknown>) => void> = {
      [id('ConnectionStartOk')]: () => {
        send(0, 'ConnectionTune', { channelMax: 100, frameMax: 0x20000, heartbeat: 0 });
      },
      [id('ConnectionOpen')]: () => {
        send(0, 'ConnectionOpenOk', { knownHosts: '' });
      },
      [id('ConnectionClose')]: () => {
        send(0, 'ConnectionCloseOk');
      },
      [id('ChannelOpen')]: (channel) => {
        send(channel, 'ChannelOpenOk', { channelId: Buffer.from('') });
      },
      [id('ChannelClose')]: (channel) => {
        send(channel, 'ChannelCloseOk');
      },
      [id('QueueDeclare')]: (channel, { queue }) => {
        send(channel, 'QueueDeclareOk', { queue, messageCount: 0, consumerCount: 0 });
      },
      [id('ConfirmSelect')]: (channel) => {
        confirms = true;
        send(channel, 'ConfirmSelectOk');
      },
      [id('BasicConsume')]: (channel, { queue }) => {
        send(channel, 'BasicConsumeOk', { consumerTag: 'consumer' });
        consumers.set(String(queue), deliverTo(channel));
      },
      [id('BasicPublish')]: (_channel, { exchange, routingKey }) => {
        receiving = {
          exchange: String(exchange),
          routingKey: String(routingKey),
          properties: {},
          body: [],
          size: 0,
        };
      },
    };
    return (pending) => {
      if (!greeted) {
        if (pending.length < GREETING_BYTES) return 0;
        greeted = true;
        send(0, 'ConnectionStart', {
          versionMajor: 0,
          versionMinor: 9,
          serverProperties: {},
          mechanisms: Buffer.from('PLAIN'),
          locales: Buffer.from('en_US'),
        });
        return GREETING_BYTES;
      }
      if (pending.length < 7 || pending.length < pending.readUInt32BE(3) + 8) return 0;
      const size = pending.readUInt32BE(3) + 8;
      const channel = pending.readUInt16BE(1);
      const payload = pending.subarray(7, size - 1);
      if (pending[0] === METHOD) {
        const method = payload.readUInt32BE(0);
        methods[method]?.(channel, defs.decode(method, payload.subarray(4)));
      } else if (receiving !== undefined && pending[0] === HEADERS) {
        receiving.size = Number(payload.readBigUInt64BE(4));
        receiving.properties = defs.decode(id('BasicProperties'), payload.subarray(12));
        complete(channel);
      } else if (receiving !== undefined && pending[0] === BODY) {
        receiving.body.push(Buffer.from(payload));
        complete(channel);
      }
      return size;
    };
  });
  return Object.assign(server, { published });
}
