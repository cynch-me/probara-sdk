/** The minimum of the Redis protocol: strings kept in memory, and an error for any key that says `broken`. */
import { serveTcp, type FakeServer } from './tcp.js';

export const bulk = (value: string | null | undefined): string =>
  value === null || value === undefined
    ? '$-1\r\n'
    : `$${String(Buffer.byteLength(value))}\r\n${value}\r\n`;
export const list = (values: readonly string[]): string =>
  `*${String(values.length)}\r\n${values.join('')}`;

/** The command at the start of `pending` and the bytes it takes, once it is whole. */
function readCommand(pending: Buffer): { command: Buffer[]; size: number } | undefined {
  let at = 0;
  const line = (): string | undefined => {
    const end = pending.indexOf('\r\n', at);
    if (end === -1) return undefined;
    const text = pending.toString('utf8', at, end);
    at = end + 2;
    return text;
  };
  const count = line();
  if (count === undefined) return undefined;
  const command: Buffer[] = [];
  for (let index = 0; index < Number(count.slice(1)); index++) {
    const length = line();
    if (length === undefined) return undefined;
    const end = at + Number(length.slice(1));
    if (pending.length < end + 2) return undefined;
    command.push(Buffer.from(pending.subarray(at, end)));
    at = end + 2;
  }
  return { command, size: at };
}

export interface FakeRedis extends FakeServer {
  data: Map<string, string>;
}

/** What answers the commands this server does not keep, `args` as they were sent. */
export type Answer = (name: string, args: Buffer[]) => Promise<string> | string | undefined;

export async function startRedis(answer: Answer = () => undefined): Promise<FakeRedis> {
  const data = new Map<string, string>();
  const reply = ([name = '', ...args]: string[]): string => {
    const [key = '', second = '', third = ''] = args;
    if (args.some((arg) => arg.includes('broken'))) return '-ERR broken command\r\n';
    switch (name.toUpperCase()) {
      case 'HELLO':
        return `%2\r\n${bulk('proto')}:3\r\n${bulk('version')}${bulk('7.0.0')}`;
      case 'INFO':
        return bulk('redis_version:7.0.0\r\nloading:0\r\n');
      case 'GET':
        return bulk(data.get(key));
      case 'MGET':
        return list(args.map((one) => bulk(data.get(one))));
      case 'SET':
        data.set(key, second);
        return '+OK\r\n';
      case 'SETEX':
        data.set(key, third);
        return '+OK\r\n';
      case 'DEL':
      case 'UNLINK':
        return `:${String(args.filter((one) => data.delete(one)).length)}\r\n`;
      default:
        return '+OK\r\n';
    }
  };
  const server = await serveTcp((socket) => {
    let queued: string[] | undefined;
    let last = Promise.resolve();
    /** Answers in the order of the commands, even when one waits. */
    const respond = (text: Promise<string> | string): void => {
      if (typeof text === 'string') last = last.then(() => void socket.write(text));
      else last = last.then(async () => void socket.write(await text));
    };
    return (pending) => {
      const read = readCommand(pending);
      if (read === undefined) return 0;
      const [first, ...args] = read.command;
      const name = (first ?? Buffer.alloc(0)).toString('utf8').toUpperCase();
      const own = answer(name, args) ?? reply(read.command.map((word) => word.toString('utf8')));
      if (name === 'MULTI') {
        queued = [];
        respond('+OK\r\n');
      } else if (name === 'EXEC') {
        respond(list(queued ?? []));
        queued = undefined;
      } else if (queued === undefined) respond(own);
      else {
        if (typeof own === 'string') queued.push(own);
        respond('+QUEUED\r\n');
      }
      return read.size;
    };
  });
  return Object.assign(server, { data });
}
