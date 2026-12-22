/** The minimum of the MongoDB protocol: finds answer one document, and a collection named `broken` fails. */
import { BSON } from 'mongodb';
import { serveTcp, type FakeServer } from './tcp.js';

const OP_REPLY = 1;
const OP_QUERY = 2004;
const OP_MSG = 2013;
const HEADER = 16;

type Document = Record<string, unknown>;

/** The command in the body section of a message; the documents of the other sections are left out. */
function readMessage(message: Buffer): Document {
  let at = HEADER + 4;
  while (at < message.length) {
    const kind = message[at];
    const size = message.readInt32LE(at + 1);
    if (kind === 0) return BSON.deserialize(message.subarray(at + 1, at + 1 + size));
    at += 1 + size;
  }
  return {};
}

/** The command of the query a client greets with, after its flags, namespace and two numbers. */
function readQuery(message: Buffer): Document {
  const name = message.indexOf(0, HEADER + 4);
  return BSON.deserialize(message.subarray(name + 9));
}

export interface FakeMongo extends FakeServer {
  commands: Document[];
}

export async function startMongo(): Promise<FakeMongo> {
  const commands: Document[] = [];
  const answer = (command: Document): Document => {
    const [name = ''] = Object.keys(command);
    if (/^(?:hello|ismaster)$/i.test(name)) {
      return {
        ok: 1,
        helloOk: true,
        isWritablePrimary: true,
        ismaster: true,
        maxBsonObjectSize: 16_777_216,
        maxMessageSizeBytes: 48_000_000,
        maxWriteBatchSize: 100_000,
        minWireVersion: 0,
        maxWireVersion: 25,
      };
    }
    commands.push(command);
    if (command[name] === 'broken') {
      return { ok: 0, code: 26, codeName: 'NamespaceNotFound', errmsg: 'no such collection' };
    }
    const cursor = {
      id: BSON.Long.ZERO,
      ns: `shop.${String(command[name])}`,
      firstBatch: [{ _id: 1, email: 'ada@example.com' }],
    };
    return name === 'find' || name === 'aggregate' ? { cursor, ok: 1 } : { n: 1, ok: 1 };
  };
  const server = await serveTcp((socket) => (pending) => {
    if (pending.length < HEADER || pending.length < pending.readInt32LE(0)) return 0;
    const size = pending.readInt32LE(0);
    const message = pending.subarray(0, size);
    const isQuery = message.readInt32LE(12) === OP_QUERY;
    const reply = BSON.serialize(answer(isQuery ? readQuery(message) : readMessage(message)));
    const prefix = Buffer.alloc(isQuery ? 20 : 5);
    if (isQuery) prefix.writeInt32LE(1, 16);
    const header = Buffer.alloc(HEADER);
    header.writeInt32LE(HEADER + prefix.length + reply.length, 0);
    header.writeInt32LE(message.readInt32LE(4), 8);
    header.writeInt32LE(isQuery ? OP_REPLY : OP_MSG, 12);
    socket.write(Buffer.concat([header, prefix, reply]));
    return size;
  });
  return Object.assign(server, { commands });
}
