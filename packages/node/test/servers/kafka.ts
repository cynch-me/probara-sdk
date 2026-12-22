/** A broker of Kafka with one partition a topic: it hands back the batches of records as they were sent. */
import { serveTcp, type FakeServer } from './tcp.js';

const PRODUCE = 0;
const FETCH = 1;
const LIST_OFFSETS = 2;
const METADATA = 3;
const OFFSET_COMMIT = 8;
const OFFSET_FETCH = 9;
const FIND_COORDINATOR = 10;
const JOIN_GROUP = 11;
const HEARTBEAT = 12;
const LEAVE_GROUP = 13;
const SYNC_GROUP = 14;
const API_VERSIONS = 18;

/** The one version of each request this broker reads. */
const VERSIONS: Readonly<Record<number, number>> = {
  [PRODUCE]: 3,
  [FETCH]: 4,
  [LIST_OFFSETS]: 0,
  [METADATA]: 0,
  [OFFSET_COMMIT]: 2,
  [OFFSET_FETCH]: 1,
  [FIND_COORDINATOR]: 0,
  [JOIN_GROUP]: 0,
  [HEARTBEAT]: 0,
  [LEAVE_GROUP]: 0,
  [SYNC_GROUP]: 0,
  [API_VERSIONS]: 0,
};

const EMPTY_POLL_MS = 10;

class Reader {
  #at = 0;
  readonly #bytes: Buffer;

  constructor(bytes: Buffer) {
    this.#bytes = bytes;
  }

  skip(count: number): this {
    this.#at += count;
    return this;
  }

  int16(): number {
    this.#at += 2;
    return this.#bytes.readInt16BE(this.#at - 2);
  }

  int32(): number {
    this.#at += 4;
    return this.#bytes.readInt32BE(this.#at - 4);
  }

  int64(): number {
    this.#at += 8;
    return Number(this.#bytes.readBigInt64BE(this.#at - 8));
  }

  bytes(size = this.int32()): Buffer {
    this.#at += Math.max(size, 0);
    return this.#bytes.subarray(this.#at - Math.max(size, 0), this.#at);
  }

  text(): string {
    return this.bytes(this.int16()).toString('utf8');
  }

  list<T>(read: () => T): T[] {
    return Array.from({ length: Math.max(this.int32(), 0) }, read);
  }
}

const int16 = (value: number): Buffer => {
  const bytes = Buffer.alloc(2);
  bytes.writeInt16BE(value);
  return bytes;
};
const int32 = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
};
const int64 = (value: number): Buffer => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigInt64BE(BigInt(value));
  return bytes;
};
const text = (value: string): Buffer =>
  Buffer.concat([int16(Buffer.byteLength(value)), Buffer.from(value)]);
const blob = (value: Buffer): Buffer => Buffer.concat([int32(value.length), value]);
const list = (values: readonly Buffer[]): Buffer =>
  Buffer.concat([int32(values.length), ...values]);

const OK = int16(0);
const RECORD_COUNT_AT = 57;

interface Topic {
  batches: { offset: number; bytes: Buffer }[];
  end: number;
}

export async function startKafka(): Promise<FakeServer> {
  const topics = new Map<string, Topic>();
  const topicOf = (name: string): Topic => {
    const known = topics.get(name) ?? { batches: [], end: 0 };
    topics.set(name, known);
    return known;
  };
  let port = 0;
  const here = () => [int32(0), text('127.0.0.1'), int32(port)];
  const perPartition = (reader: Reader, answer: (topic: string) => Buffer[]): Buffer =>
    list(
      reader.list(() => {
        const name = reader.text();
        const partitions = reader.list(() =>
          Buffer.concat([int32(reader.int32()), ...answer(name)]),
        );
        return Buffer.concat([text(name), list(partitions)]);
      }),
    );
  const answers: Record<number, (reader: Reader) => Buffer> = {
    [API_VERSIONS]: () =>
      Buffer.concat([
        OK,
        list(
          Object.entries(VERSIONS).map(([key, version]) =>
            Buffer.concat([int16(Number(key)), int16(version), int16(version)]),
          ),
        ),
      ]),
    [METADATA]: (reader) =>
      Buffer.concat([
        list([Buffer.concat(here())]),
        list(
          reader.list(() => {
            const replicas = list([int32(0)]);
            const partition = Buffer.concat([OK, int32(0), int32(0), replicas, replicas]);
            return Buffer.concat([OK, text(reader.text()), list([partition])]);
          }),
        ),
      ]),
    [PRODUCE](reader) {
      reader.text();
      reader.skip(6);
      const stored = perPartition(reader, (name) => {
        const topic = topicOf(name);
        const bytes = Buffer.from(reader.bytes());
        const offset = topic.end;
        bytes.writeBigInt64BE(BigInt(offset));
        topic.batches.push({ offset, bytes });
        topic.end += bytes.readInt32BE(RECORD_COUNT_AT);
        return [OK, int64(offset), int64(-1)];
      });
      return Buffer.concat([stored, int32(0)]);
    },
    [FETCH](reader) {
      reader.skip(17);
      const found = perPartition(reader, (name) => {
        const from = reader.int64();
        reader.skip(4);
        const { batches, end } = topicOf(name);
        const pending = batches.filter(({ offset }) => offset >= from).map(({ bytes }) => bytes);
        return [OK, int64(end), int64(end), int32(0), blob(Buffer.concat(pending))];
      });
      return Buffer.concat([int32(0), found]);
    },
    [LIST_OFFSETS](reader) {
      reader.skip(4);
      return perPartition(reader, () => {
        reader.skip(12);
        return [OK, list([int64(0)])];
      });
    },
    [OFFSET_FETCH](reader) {
      reader.text();
      return perPartition(reader, () => [int64(-1), text(''), OK]);
    },
    [OFFSET_COMMIT](reader) {
      reader.text();
      reader.skip(4);
      reader.text();
      reader.skip(8);
      return perPartition(reader, () => {
        reader.skip(8);
        reader.text();
        return [OK];
      });
    },
    [FIND_COORDINATOR]: () => Buffer.concat([OK, ...here()]),
    [JOIN_GROUP](reader) {
      reader.text();
      reader.skip(4);
      reader.text();
      reader.text();
      const [protocol] = reader.list(() => ({ name: reader.text(), metadata: reader.bytes() }));
      const member = text('member');
      return Buffer.concat([
        OK,
        int32(1),
        text(protocol?.name ?? ''),
        member,
        member,
        list([Buffer.concat([member, blob(protocol?.metadata ?? Buffer.alloc(0))])]),
      ]);
    },
    [SYNC_GROUP](reader) {
      reader.text();
      reader.skip(4);
      reader.text();
      const [assignment] = reader.list(() => {
        reader.text();
        return reader.bytes();
      });
      return Buffer.concat([OK, blob(assignment ?? Buffer.alloc(0))]);
    },
    [HEARTBEAT]: () => OK,
    [LEAVE_GROUP]: () => OK,
  };
  const server = await serveTcp((socket) => (pending) => {
    if (pending.length < 4 || pending.length < pending.readInt32BE(0) + 4) return 0;
    const size = pending.readInt32BE(0) + 4;
    const reader = new Reader(Buffer.from(pending.subarray(4, size)));
    const key = reader.int16();
    reader.skip(2);
    const correlation = reader.int32();
    reader.text();
    const answer = answers[key]?.(reader) ?? Buffer.alloc(0);
    const reply = blob(Buffer.concat([int32(correlation), answer]));
    if (key === FETCH) setTimeout(() => socket.write(reply), EMPTY_POLL_MS);
    else socket.write(reply);
    return size;
  });
  port = server.port;
  return server;
}
