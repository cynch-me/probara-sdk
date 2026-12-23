/** What BullMQ asks Redis: its scripts told by the comment they start with, and jobs kept in memory. */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { bulk, list, startRedis, type FakeRedis } from './redis.js';

const load = createRequire(import.meta.url);
const { unpack } = createRequire(load.resolve('bullmq'))('msgpackr') as {
  unpack: (bytes: Buffer) => unknown;
};

const NUMBER_0 = ':0\r\n';
const NOTHING = list([NUMBER_0, NUMBER_0, NUMBER_0, NUMBER_0]);
const POLL_MS = 10;

export async function startBull(): Promise<FakeRedis> {
  const scripts = new Map<string, string>();
  const waiting: string[] = [];
  let added = 0;
  const addJob = (packed: Buffer, data: Buffer, options: Buffer): string => {
    const [, , name, timestamp] = unpack(packed) as [string, string, string, number];
    const id = String(++added);
    const fields = {
      name,
      data: data.toString(),
      opts: JSON.stringify(unpack(options)),
      timestamp,
    };
    const job = list(
      Object.entries(fields)
        .flat()
        .map((field) => bulk(String(field))),
    );
    waiting.push(list([job, bulk(id), NUMBER_0, NUMBER_0]));
    return bulk(id);
  };
  const run = (script: string, keys: number, args: Buffer[]): string => {
    const [first, second, third] = args.slice(keys);
    if (/^--\[\[\s*Adds a job/.test(script) && first && second && third) {
      return addJob(first, second, third);
    }
    if (/^--\[\[\s*Move next job/.test(script)) return waiting.shift() ?? NOTHING;
    if (/^--\[\[\s*Move job from active/.test(script)) return NOTHING;
    return list([]);
  };
  const shaOf = (script: string): string => createHash('sha1').update(script).digest('hex');
  return startRedis((name, args) => {
    const [first = Buffer.alloc(0), second = Buffer.alloc(0), ...rest] = args;
    const word = first.toString();
    switch (name) {
      case 'EVALSHA': {
        const script = scripts.get(word);
        return script === undefined
          ? '-NOSCRIPT No matching script\r\n'
          : run(script, Number(second.toString()), rest);
      }
      case 'EVAL':
        scripts.set(shaOf(word), word);
        return run(word, Number(second.toString()), rest);
      case 'SCRIPT': {
        if (word.toUpperCase() === 'EXISTS') {
          return list(
            [second, ...rest].map((sha) => `:${String(+scripts.has(sha.toString()))}\r\n`),
          );
        }
        scripts.set(shaOf(second.toString()), second.toString());
        return bulk(shaOf(second.toString()));
      }
      case 'BZPOPMIN':
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(waiting.length > 0 ? list([bulk(word), bulk('0'), bulk('0')]) : '*-1\r\n');
          }, POLL_MS);
        });
      default:
        return undefined;
    }
  });
}
