/** The spans of ioredis and redis, against a server that speaks the protocol of Redis. */
import { createRequire } from 'node:module';
import { Redis } from 'ioredis';
import { createClient } from 'redis';
import { beforeEach, describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startRedis, type FakeRedis } from '../../test/servers/redis.js';
import { attribute, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const load = createRequire(import.meta.url);
const { Redis: Redis5 } = load('ioredis5') as { Redis: typeof Redis };
interface Redis3 {
  get(key: string, callback: (error: unknown, value: string | null) => void): void;
  set(key: string, value: string, callback: (error: unknown, value: unknown) => void): void;
  mget(keys: string[], callback: (error: unknown, value: unknown) => void): void;
  del(key: string, callback: (error: unknown, value: unknown) => void): void;
  end(flush: boolean): void;
  on(event: string, listener: () => void): void;
}
const redis3 = load('redis3') as { createClient(port: number, host: string): Redis3 };

const sdk = sdkFixture();
let server: FakeRedis;
beforeEach(async () => {
  server = await startRedis();
  sdk.after(() => {
    server.close();
  });
});

const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);

interface Commands {
  get(key: string): Promise<unknown>;
  mget(...keys: string[]): Promise<unknown>;
  set(key: string, value: string): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

function openIoredis(library: typeof Redis): Promise<Commands> {
  const client = new library(server.port, '127.0.0.1', { maxRetriesPerRequest: 0 });
  client.on('error', () => undefined);
  sdk.after(() => {
    client.disconnect();
  });
  return Promise.resolve(client);
}

async function openRedis(library: typeof createClient): Promise<Commands> {
  const client = library({ socket: { host: '127.0.0.1', port: server.port } });
  client.on('error', () => undefined);
  await client.connect();
  sdk.after(() => {
    (client as unknown as { disconnect: () => unknown }).disconnect();
  });
  return {
    get: (key) => client.get(key),
    mget: (...keys) => client.mGet(keys),
    set: (key, value) => client.set(key, value),
    del: (key) => client.del(key),
  };
}

function openRedis3(): Promise<Commands> {
  const client = redis3.createClient(server.port, '127.0.0.1');
  client.on('error', () => undefined);
  sdk.after(() => {
    client.end(false);
  });
  const asked = (ask: (done: (error: unknown, value: unknown) => void) => void) =>
    new Promise<unknown>((resolve, reject) => {
      ask((error, value) => {
        if (error === null) resolve(value);
        else reject(error instanceof Error ? error : new Error('refused', { cause: error }));
      });
    });
  return Promise.resolve({
    get: (key) =>
      asked((done) => {
        client.get(key, done);
      }),
    mget: (...keys) =>
      asked((done) => {
        client.mget(keys, done);
      }),
    set: (key, value) =>
      asked((done) => {
        client.set(key, value, done);
      }),
    del: (key) =>
      asked((done) => {
        client.del(key, done);
      }),
  });
}

describe.each([
  ['ioredis', () => openIoredis(Redis)],
  ['ioredis before it published its work', () => openIoredis(Redis5)],
  ['redis', () => openRedis(createClient)],
  [
    'redis 4',
    () => openRedis((load('redis4') as { createClient: typeof createClient }).createClient),
  ],
  ['redis 3', openRedis3],
])('%s', (_name, open) => {
  it('records each command without its keys and values', async () => {
    sdk.init();
    const redis = await open();
    await inRequest(async () => {
      expect(await redis.set('user:ada', 'secret value')).toBe('OK');
      expect(await redis.get('user:ada')).toBe('secret value');
      expect(await redis.mget('user:ada', 'user:bob')).toEqual(['secret value', null]);
      await expect(redis.get('broken')).rejects.toThrow('broken command');
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db.query SET',
      '  db.query GET',
      '  db.query MGET',
      '  db.query GET',
    ]);
    const get = spans.find(({ name }) => name === 'GET');
    expect(attribute(get, 'db.system.name')).toBe('redis');
    expect(attribute(get, 'db.query.text')).toBe('GET ?');
    expect(attribute(get, 'db.operation.name')).toBe('GET');
    expect(attribute(get, 'db.namespace')).toBe('0');
    expect(attribute(get, 'server.address')).toBe('127.0.0.1');
    expect(attribute(get, 'server.port')).toBe(server.port);
    expect(attribute(get, 'sentry.origin')).toBe('auto.db.redis');
    expect(spans.filter(({ status }) => status === 'error')).toHaveLength(1);
    expect(JSON.stringify(spans)).not.toMatch(/user:(?:ada|bob)|secret/);
  });

  it('turns the keys of a cache into cache spans', async () => {
    sdk.init({ integrations: [Probara.redisIntegration({ cachePrefixes: ['session:'] })] });
    const redis = await open();
    await inRequest(async () => {
      await redis.get('session:42');
      await redis.set('session:42', 'four');
      await redis.get('session:42');
      await redis.mget('session:42', 'other');
      await redis.del('session:42');
      await redis.get('other');
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  cache.get session:*',
      '  cache.put session:*',
      '  cache.get session:*',
      '  cache.get session:*',
      '  cache.remove session:*',
      '  db.query GET',
    ]);
    const put = spans.find((span) => attribute(span, 'sentry.op') === 'cache.put');
    expect(attribute(put, 'cache.item_size')).toBe(4);
    const [miss, hit] = spans.filter((span) => attribute(span, 'sentry.op') === 'cache.get');
    expect(attribute(miss, 'cache.hit')).toBe(false);
    expect(attribute(miss, 'cache.item_size')).toBeUndefined();
    expect(attribute(hit, 'cache.hit')).toBe(true);
    expect(attribute(hit, 'cache.item_size')).toBe(4);
    expect(attribute(hit, 'cache.key')).toEqual(['session:*']);
    expect(attribute(hit, 'network.peer.address')).toBe('127.0.0.1');
    expect(attribute(hit, 'network.peer.port')).toBe(server.port);
    expect(JSON.stringify(spans)).not.toContain('session:42');
  });

  it('sends keys, cut, when the app collects the data of its queries, and never values', async () => {
    sdk.init({
      dataCollection: { databaseQueryData: true },
      integrations: [
        Probara.redisIntegration({ cachePrefixes: ['session:'], maxCacheKeyLength: 12 }),
      ],
    });
    const redis = await open();
    await inRequest(async () => {
      await redis.set('user:ada', 'secret');
      await redis.get('session:123456789');
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(
      attribute(
        spans.find(({ name }) => name === 'SET'),
        'db.query.text',
      ),
    ).toBe('SET user:ada ?');
    const cache = spans.find((span) => attribute(span, 'sentry.op') === 'cache.get');
    expect(cache?.name).toBe('session:1234…');
    expect(attribute(cache, 'cache.key')).toEqual(['session:1234…']);
    expect(JSON.stringify(spans)).not.toContain('secret');
  });
});

describe('several commands at once', () => {
  it('records a transaction of ioredis with its commands', async () => {
    sdk.init();
    const redis = (await openIoredis(Redis)) as Redis;
    const replies = await inRequest(() => redis.multi().set('a', '1').get('a').exec());
    expect(replies).toEqual([
      [null, 'OK'],
      [null, '1'],
    ]);
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db.query redis.multi',
      '    db.query MULTI',
      '    db.query SET',
      '    db.query GET',
      '    db.query EXEC',
    ]);
    expect(
      attribute(
        spans.find(({ name }) => name === 'redis.multi'),
        'db.operation.batch.size',
      ),
    ).toBe(2);
  });

  it('rejects nothing on its own when a pipeline of an older ioredis fails', async () => {
    sdk.init();
    const redis = (await openIoredis(Redis5)) as Redis;
    const replies = await inRequest(() => redis.pipeline().get('broken').get('a').exec());
    expect(replies?.[0]?.[0]).toBeInstanceOf(Error);
    expect(tree(await segmentsSent(sdk.ingest))).toEqual([
      'test request',
      '  db.query GET',
      '  db.query GET',
    ]);
    expect(sdk.ingest.events()).toEqual([]);
  });

  it('records opening the connection', async () => {
    sdk.init();
    await inRequest(() => openRedis(createClient));
    expect(tree(await segmentsSent(sdk.ingest))).toContain('  db redis.connect');
  });
});
