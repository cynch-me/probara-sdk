/** Commands to Redis made with ioredis and redis: a span each, and those of a cache as cache spans. */
import type { Attributes, Client, Integration, RecordingSpan, Scope } from '@probara/error-core';
import {
  callSpan,
  endCall,
  failCall,
  followCallback,
  followPromise,
  stopAll,
  type CallDescription,
} from './calls.js';
import { followChannel } from './channel.js';
import { databaseAttributes, databaseCall, type Database } from './database.js';
import { instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';

export interface RedisIntegrationOptions {
  /**
   * What the keys of your cache start with. Reading, writing and removing them become `cache.get`,
   * `cache.put` and `cache.remove` spans. Only the prefix is sent, followed by `*`, unless
   * `dataCollection.databaseQueryData` is on.
   */
  cachePrefixes?: readonly string[];
  /** How long the keys sent may be. 1024 by default. */
  maxCacheKeyLength?: number;
}

const DEFAULT_KEY_LENGTH = 1024;

const CACHE_OPS: Readonly<Record<string, string>> = {
  GET: 'cache.get',
  MGET: 'cache.get',
  SET: 'cache.put',
  SETEX: 'cache.put',
  DEL: 'cache.remove',
  UNLINK: 'cache.remove',
};

/** The commands whose arguments are all keys, and those where only the first one is. */
const ONLY_KEYS =
  /^(?:M?GET|DEL|UNLINK|EXISTS|TOUCH|GETDEL|P?TTL|TYPE|PERSIST|INCR|DECR|STRLEN|[HL]LEN|HGETALL|HKEYS|HVALS|SMEMBERS|[SZ]CARD|SINTER|SUNION|SDIFF)$/;
const KEY_FIRST =
  /^(?:SET|SETEX|PSETEX|SETNX|GETSET|GETEX|APPEND|P?EXPIRE(?:AT)?|(?:INCR|DECR)BY|INCRBYFLOAT|GETRANGE|SETRANGE|H[A-Z]+|L(?:PUSH|PUSHX|POP|RANGE|REM|TRIM|INDEX|INSERT|SET|POS)|R(?:PUSH|PUSHX|POP)|S(?:ADD|REM|POP|ISMEMBER|MISMEMBER|RANDMEMBER)|Z(?:ADD|REM|SCORE|RANGE|RANK|COUNT|INCRBY|REVRANGE|REVRANK|RANGEBYSCORE|POPMIN|POPMAX)|X(?:ADD|LEN|RANGE|DEL|TRIM|ACK))$/;

interface Server {
  address?: unknown;
  port?: unknown;
  database?: unknown;
}

interface Command {
  name: string;
  args: readonly unknown[];
  server: Server;
}

const databaseOf = ({ address, port, database = 0 }: Server): Database => ({
  system: 'redis',
  origin: 'auto.db.redis',
  namespace: database,
  host: address,
  port,
});

/** The size of a value as Redis keeps it; nothing for one the client has parsed. */
function sizeOf(value: unknown): number | undefined {
  if (Array.isArray(value)) {
    return value.reduce<number>((total, one) => total + (sizeOf(one) ?? 0), 0);
  }
  if (typeof value === 'number') return String(value).length;
  return typeof value === 'string' || value instanceof Uint8Array
    ? Buffer.byteLength(value)
    : undefined;
}

const isHit = (value: unknown): boolean =>
  Array.isArray(value) ? value.some(isHit) : value !== null && value !== undefined;

class Commands {
  readonly #client: Client;
  readonly #prefixes: readonly string[];
  readonly #keyLength: number;

  constructor(client: Client, options: RedisIntegrationOptions) {
    this.#client = client;
    this.#prefixes = options.cachePrefixes ?? [];
    this.#keyLength = options.maxCacheKeyLength ?? DEFAULT_KEY_LENGTH;
  }

  get #sendsKeys(): boolean {
    return this.#client.telemetry.dataCollection.databaseQueryData;
  }

  #cut(key: string): string {
    return key.length > this.#keyLength ? `${key.slice(0, this.#keyLength)}…` : key;
  }

  /** The keys of a command of the cache, as they may be sent; nothing for one of other keys. */
  #cacheKeys(name: string, args: readonly unknown[]): string[] | undefined {
    if (this.#prefixes.length === 0 || CACHE_OPS[name] === undefined) return undefined;
    const keys = (ONLY_KEYS.test(name) ? args : args.slice(0, 1)).map(String);
    const cached = keys.flatMap((key) => {
      const prefix = this.#prefixes.find((one) => key.startsWith(one));
      if (prefix === undefined) return [];
      return [this.#sendsKeys ? this.#cut(key) : `${prefix}*`];
    });
    return cached.length === 0 ? undefined : [...new Set(cached)];
  }

  /** The command as it would be typed: its keys only when they may be sent, its values never. */
  #text(name: string, args: readonly unknown[]): string {
    let keys = 0;
    if (this.#sendsKeys) {
      if (ONLY_KEYS.test(name)) keys = args.length;
      else if (KEY_FIRST.test(name)) keys = 1;
    }
    const shown = args.slice(0, keys).map((key) => this.#cut(String(key)));
    return [name, ...shown, ...(args.length > keys ? ['?'] : [])].join(' ');
  }

  describe({ name: given, args, server }: Command): CallDescription {
    const name = given.toUpperCase();
    const attributes: Attributes = {
      ...databaseAttributes(databaseOf(server)),
      'db.query.text': this.#text(name, args),
      'db.query.summary': name,
      'db.operation.name': name,
    };
    const keys = this.#cacheKeys(name, args);
    const op = CACHE_OPS[name];
    if (keys === undefined || op === undefined) return { name, op: 'db.query', attributes };
    return {
      name: this.#cut(keys.join(', ')),
      op,
      attributes: {
        ...attributes,
        'cache.key': keys,
        'network.peer.address': attributes['server.address'],
        'network.peer.port': attributes['server.port'],
      },
    };
  }

  start(command: () => Command): RecordingSpan | undefined {
    return callSpan(this.#client, () => this.describe(command()));
  }
}

/** Adds to a read of the cache whether it found something, and how long it is. */
function setCacheResult(span: RecordingSpan, value: unknown): void {
  if (span.attributes['cache.key'] === undefined || span.attributes['sentry.op'] !== 'cache.get') {
    return;
  }
  const hit = isHit(value);
  span.setAttributes({ 'cache.hit': hit, 'cache.item_size': hit ? sizeOf(value) : undefined });
}

/** What the clients publish in place of a value. */
const HIDDEN = '?';

/** Adds to a write of the cache how long the value is, unless it is not known. */
function setWrittenSize(span: RecordingSpan, name: string, args: readonly unknown[]): void {
  if (span.attributes['sentry.op'] !== 'cache.put') return;
  const value = args[name.toUpperCase() === 'SETEX' ? 2 : 1];
  if (value !== HIDDEN) span.setAttribute('cache.item_size', sizeOf(value));
}

interface Published {
  command?: unknown;
  args?: readonly unknown[];
  database?: unknown;
  serverAddress?: unknown;
  serverPort?: unknown;
  batchMode?: unknown;
  batchSize?: number;
}

const serverOf = ({ serverAddress, serverPort, database }: Published): Server => ({
  address: serverAddress,
  port: serverPort,
  database,
});

/** The arguments of each command, by the ones published for it. */
type FullArguments = WeakMap<object, readonly unknown[]>;

function keepArguments(known: FullArguments): () => void {
  return onCall('redis.arguments', (original, self, args) => {
    const published = Reflect.apply(original, self, args) as object;
    const given = args.at(-1);
    if (Array.isArray(given)) known.set(published, given);
    return published;
  });
}

/** What ioredis and redis publish themselves, each under a name of its own. */
function followPublished(
  client: Client,
  commands: Commands,
  library: string,
  known: FullArguments,
): (() => void)[] {
  const follow = (
    channel: string,
    open: (published: Published) => RecordingSpan | undefined,
  ): (() => void) =>
    followChannel(client, `${library}:${channel}`, open, (span, { error, result }) => {
      if (error === undefined) endCall(span, result, setCacheResult);
      else failCall(span, error);
    });
  return [
    follow('command', (published) => {
      const name = String(published.command);
      const all = known.get(published.args ?? published) ?? published.args ?? [];
      const args = library === 'node-redis' ? all.slice(1) : all;
      const span = commands.start(() => ({ name, args, server: serverOf(published) }));
      if (span !== undefined) setWrittenSize(span, name, args);
      return span;
    }),
    follow('batch', (published) =>
      callSpan(client, () => {
        const mode = String(published.batchMode).toLowerCase();
        const { attributes } = databaseCall(databaseOf(serverOf(published)), mode);
        return {
          name: `redis.${mode}`,
          op: 'db.query',
          attributes: { ...attributes, 'db.operation.batch.size': published.batchSize },
        };
      }),
    ),
    follow('connect', (published) =>
      callSpan(client, () => databaseCall(databaseOf(serverOf(published)), 'redis.connect')),
    ),
  ];
}

/** A command of the versions of ioredis that publish nothing: a pipeline ignores its promise. */
interface OwnCommand {
  name: string;
  args: readonly unknown[];
  resolve: AnyFunction;
  reject: AnyFunction;
}

interface OwnClient {
  options?: { host?: unknown; port?: unknown; db?: unknown; path?: unknown };
  condition?: { select?: unknown } | null;
}

function followCommand(command: OwnCommand, span: RecordingSpan): void {
  const { resolve, reject } = command;
  command.resolve = function (this: unknown, ...args) {
    endCall(span, args[0], setCacheResult);
    return Reflect.apply(resolve, this, args);
  };
  command.reject = function (this: unknown, ...args) {
    failCall(span, args[0]);
    return Reflect.apply(reject, this, args);
  };
}

function traceIoredis(commands: Commands): () => void {
  const seen = new WeakSet();
  return onCall('ioredis.command', (original, self, args) => {
    const command = args[0] as OwnCommand;
    if (!seen.has(command)) {
      seen.add(command);
      const span = commands.start(() => {
        const { options = {}, condition } = self as OwnClient;
        return {
          name: command.name,
          args: command.args,
          server: {
            address: options.path ?? options.host,
            port: options.port,
            database: condition?.select ?? options.db,
          },
        };
      });
      if (span !== undefined) {
        setWrittenSize(span, command.name, command.args);
        followCommand(command, span);
      }
    }
    return Reflect.apply(original, self, args);
  });
}

/** Newer versions publish a command once it is written, maybe later and from the socket. */
function keepIoredisScope(client: Client): () => void {
  const { scopes } = client.telemetry;
  const callers = new WeakMap<object, Scope>();
  return onCall('ioredis.scope', (original, self, args) => {
    const command = args[0] as object;
    const run = (): unknown => Reflect.apply(original, self, args);
    const caller = callers.get(command);
    if (caller !== undefined) return scopes.run(caller, run);
    callers.set(command, client.scope);
    return run();
  });
}

interface Redis4Options {
  socket?: { host?: unknown; port?: unknown; path?: unknown };
  database?: unknown;
}

/**
 * redis 4 knows its server where a command is called and its arguments where it is queued. The first
 * is only seen when it loads after the SDK.
 */
function traceRedis4(client: Client, commands: Commands): (() => void)[] {
  const queues = new WeakMap<object, Redis4Options>();
  let calling: Redis4Options | undefined;
  return [
    onCall('redis.client', (original, self, args) => {
      calling = (self as { options?: Redis4Options }).options;
      try {
        return Reflect.apply(original, self, args);
      } finally {
        calling = undefined;
      }
    }),
    onCall('redis.queue', (original, self, args) => {
      const run = (): unknown => Reflect.apply(original, self, args);
      const queue = self as object;
      if (calling !== undefined) queues.set(queue, calling);
      const [words, options] = args as [readonly unknown[], { asap?: boolean } | undefined];
      if (options?.asap === true) return run();
      const [name, ...rest] = words;
      const span = commands.start(() => {
        const known = queues.get(queue);
        const { path, host = 'localhost', port = 6379 } = known?.socket ?? {};
        const server = { address: path ?? host, port, database: known?.database };
        return { name: String(name), args: rest, server: known === undefined ? {} : server };
      });
      if (span === undefined) return run();
      setWrittenSize(span, String(name), rest);
      return followPromise(client, span, run, setCacheResult);
    }),
  ];
}

interface Redis3Command {
  command: string;
  args: readonly unknown[];
  callback?: AnyFunction;
}

interface Redis3Client {
  connection_options?: { host?: unknown; port?: unknown; path?: unknown };
  selected_db?: unknown;
}

function traceRedis3(client: Client, commands: Commands): () => void {
  const seen = new WeakSet();
  return onCall('redis.send', (original, self, args) => {
    const command = args[0] as Redis3Command;
    if (!seen.has(command)) {
      seen.add(command);
      const span = commands.start(() => {
        const { connection_options: { host, port, path } = {}, selected_db } = self as Redis3Client;
        return {
          name: command.command,
          args: command.args.flat(),
          server: { address: path ?? host, port, database: selected_db },
        };
      });
      if (span !== undefined) setWrittenSize(span, command.command, command.args.flat());
      if (typeof command.callback === 'function' || span !== undefined) {
        command.callback = followCallback(
          client,
          span,
          command.callback ?? (() => undefined),
          setCacheResult,
        );
      }
    }
    return Reflect.apply(original, self, args);
  });
}

/**
 * Records the commands made with ioredis and redis, without their keys and values. On by default
 * while tracing is; add it to say which keys are a cache.
 */
export function redisIntegration(options: RedisIntegrationOptions = {}): Integration {
  return instrumentation('Redis', (client) => {
    const commands = new Commands(client, options);
    const known: FullArguments = new WeakMap();
    return stopAll([
      keepArguments(known),
      ...followPublished(client, commands, 'ioredis', known),
      ...followPublished(client, commands, 'node-redis', known),
      traceIoredis(commands),
      keepIoredisScope(client),
      ...traceRedis4(client, commands),
      traceRedis3(client, commands),
    ]);
  });
}
