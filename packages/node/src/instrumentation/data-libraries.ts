/** Which files of the databases, caches, queues and schedulers are changed as they load. */
import type { LibraryFile } from './libraries.js';
import type { AnyFunction, Interceptable } from './load.js';

export function prototypeOf(value: unknown): Interceptable | undefined {
  return typeof value === 'function'
    ? ((value as { prototype?: Interceptable }).prototype ?? undefined)
    : undefined;
}

/** What a file exports by default: compiled to CommonJS, it is in a property of what it exports. */
function classOf(exported: unknown): unknown {
  return typeof exported === 'object' && exported !== null && 'default' in exported
    ? exported.default
    : exported;
}

type Place = Pick<LibraryFile, 'library' | 'integration' | 'file'> &
  Partial<Pick<LibraryFile, 'bindings' | 'minified' | 'unlessBeside'>>;

/** The class each file declares, with the methods that ask a point first. */
export function methods(place: Place, points: Readonly<Record<string, string>>): LibraryFile {
  const { bindings = ['default'] } = place;
  return {
    ...place,
    bindings,
    change(declared, { intercept }) {
      for (const binding of bindings) {
        for (const [method, point] of Object.entries(points)) {
          intercept(prototypeOf(classOf(declared[binding])), method, point);
        }
      }
      return undefined;
    },
  };
}

const postgres: LibraryFile[] = [
  methods(
    { library: 'pg', integration: 'Postgres', file: /\/pg\/lib\/(?:native\/)?client\.js$/ },
    { query: 'pg.query', connect: 'pg.connect' },
  ),
  methods(
    { library: 'pg-pool', integration: 'Postgres', file: /\/pg-pool\/index\.js$/ },
    { connect: 'pg.pool' },
  ),
];

const postgresJs: LibraryFile = {
  library: 'postgres',
  integration: 'PostgresJs',
  file: /\/postgres\/(?:cjs\/)?src\/query\.js$/,
  bindings: ['Query'],
  unlessBeside: 'diagnostics.js',
  change({ Query }, { intercept }) {
    intercept(prototypeOf(Query), 'handle', 'postgresjs.query');
    return undefined;
  },
};

const neon: LibraryFile = {
  library: '@neondatabase/serverless',
  integration: 'Neon',
  file: /\/@neondatabase\/serverless\/index\.m?js$/,
  bindings: ['Client', 'Pool', 'NeonQueryPromise'],
  minified: true,
  change({ Client, Pool, NeonQueryPromise }, { intercept }) {
    intercept(prototypeOf(Client), 'query', 'neon.query');
    intercept(prototypeOf(Client), 'connect', 'neon.connect');
    intercept(prototypeOf(Pool), 'connect', 'neon.pool');
    for (const method of ['then', 'catch', 'finally']) {
      intercept(prototypeOf(NeonQueryPromise), method, 'neon.http');
    }
    return undefined;
  },
};

const mysql: LibraryFile[] = [
  methods(
    { library: 'mysql', integration: 'Mysql', file: /\/mysql\/lib\/Connection\.js$/ },
    { query: 'mysql.query' },
  ),
  methods(
    { library: 'mysql', integration: 'Mysql', file: /\/mysql\/lib\/Pool\.js$/ },
    { getConnection: 'mysql.pool' },
  ),
  ...['', 'base/'].flatMap((folder) => {
    const place = {
      library: 'mysql2',
      integration: 'Mysql2',
      unlessBeside: `${folder && '../'}tracing.js`,
    };
    return [
      methods(
        { ...place, file: new RegExp(`/mysql2/lib/${folder}connection\\.js$`) },
        { query: 'mysql2.query', execute: 'mysql2.query' },
      ),
      methods(
        { ...place, file: new RegExp(`/mysql2/lib/${folder}pool\\.js$`) },
        { getConnection: 'mysql2.pool' },
      ),
    ];
  }),
];

/** What the clients publish leaves out arguments that a cache needs, such as the keys of `MGET`. */
const publishedArguments = (library: string, file: RegExp): LibraryFile => ({
  library,
  integration: 'Redis',
  file,
  bindings: ['sanitizeArgs'],
  change({ sanitizeArgs }, { interceptable }) {
    return typeof sanitizeArgs === 'function'
      ? { sanitizeArgs: interceptable(sanitizeArgs as AnyFunction, 'redis.arguments') }
      : undefined;
  },
});

const redis: LibraryFile[] = [
  publishedArguments('ioredis', /\/ioredis\/built\/tracing\.js$/),
  publishedArguments('@redis/client', /\/@redis\/client\/dist\/lib\/client\/tracing\.js$/),
  methods(
    {
      library: 'ioredis',
      integration: 'Redis',
      file: /\/ioredis\/built\/(?:Redis|redis\/index)\.js$/,
      unlessBeside: 'tracing.js',
    },
    { sendCommand: 'ioredis.command' },
  ),
  methods(
    { library: 'ioredis', integration: 'Redis', file: /\/ioredis\/built\/Redis\.js$/ },
    { sendCommand: 'ioredis.scope' },
  ),
  {
    library: 'redis',
    integration: 'Redis',
    file: /\/redis\/index\.js$/,
    bindings: ['RedisClient'],
    change({ RedisClient }, { intercept }) {
      intercept(prototypeOf(RedisClient), 'internal_send_command', 'redis.send');
      return undefined;
    },
  },
  methods(
    {
      library: '@redis/client',
      integration: 'Redis',
      file: /\/@redis\/client\/dist\/lib\/client\/commands-queue\.js$/,
      unlessBeside: 'tracing.js',
    },
    { addCommand: 'redis.queue' },
  ),
  {
    library: '@redis/client',
    integration: 'Redis',
    file: /\/@redis\/client\/dist\/lib\/commander\.js$/,
    bindings: ['attachCommands'],
    unlessBeside: 'client/tracing.js',
    change({ attachCommands }, { interceptable }) {
      if (typeof attachCommands !== 'function') return undefined;
      return {
        attachCommands: (config: { executor: AnyFunction }) =>
          Reflect.apply(attachCommands, undefined, [
            { ...config, executor: interceptable(config.executor, 'redis.client') },
          ]) as unknown,
      };
    },
  },
];

const mongodb: LibraryFile = {
  library: 'mongodb',
  integration: 'Mongo',
  file: /\/mongodb\/lib\/cmap\/connection\.js$/,
  bindings: ['Connection'],
  change({ Connection }, { intercept }) {
    intercept(prototypeOf(Connection), 'command', 'mongodb.command');
    return undefined;
  },
};

const MONGOOSE = {
  library: 'mongoose',
  integration: 'Mongoose',
  unlessBeside: 'tracing.js',
} as const;

const mongoose: LibraryFile[] = [
  methods({ ...MONGOOSE, file: /\/mongoose\/lib\/query\.js$/ }, { exec: 'mongoose.query' }),
  methods({ ...MONGOOSE, file: /\/mongoose\/lib\/aggregate\.js$/ }, { exec: 'mongoose.aggregate' }),
  {
    ...MONGOOSE,
    file: /\/mongoose\/lib\/model\.js$/,
    bindings: ['default'],
    change({ default: model }, { intercept }) {
      intercept(prototypeOf(model), 'save', 'mongoose.save');
      intercept(model as Interceptable, 'insertMany', 'mongoose.insertMany');
      intercept(model as Interceptable, 'bulkWrite', 'mongoose.bulkWrite');
      return undefined;
    },
  },
];

const tedious = methods(
  { library: 'tedious', integration: 'Tedious', file: /\/tedious\/lib\/connection\.js$/ },
  {
    execSql: 'tedious.request',
    execSqlBatch: 'tedious.request',
    execBulkLoad: 'tedious.request',
    prepare: 'tedious.request',
    execute: 'tedious.request',
    callProcedure: 'tedious.callProcedure',
  },
);

const clickhouse: LibraryFile[] = ['@clickhouse/client', '@clickhouse/client-common'].map(
  (library) =>
    methods(
      {
        library,
        integration: 'ClickHouse',
        file: /\/@clickhouse\/client(?:-common)?\/dist\/(?:common\/)?client\.js$/,
        bindings: ['ClickHouseClient'],
      },
      {
        query: 'clickhouse.query',
        command: 'clickhouse.query',
        exec: 'clickhouse.query',
        insert: 'clickhouse.insert',
      },
    ),
);

const pools: LibraryFile[] = [
  methods(
    { library: 'generic-pool', integration: 'GenericPool', file: /\/generic-pool\/lib\/Pool\.js$/ },
    { acquire: 'generic-pool.acquire' },
  ),
  methods(
    { library: 'dataloader', integration: 'Dataloader', file: /\/dataloader\/index\.js$/ },
    { load: 'dataloader.load' },
  ),
  {
    library: 'lru-memoizer',
    integration: 'LruMemoizer',
    file: /\/lru-memoizer\/(?:lib\/)?index\.js$/,
    bindings: ['default'],
    replaces: true,
    change({ default: memoizer }, { interceptable }) {
      if (typeof memoizer !== 'function') return undefined;
      const memoize = (...args: unknown[]): unknown => {
        const memoized: unknown = Reflect.apply(memoizer, undefined, args);
        return typeof memoized === 'function'
          ? interceptable(memoized as AnyFunction, 'lru-memoizer.call')
          : memoized;
      };
      return { default: Object.assign(memoize, memoizer) };
    },
  },
  methods(
    { library: 'knex', integration: 'Knex', file: /\/knex\/lib\/client\.js$/ },
    { query: 'knex.query' },
  ),
];

const amqplib: LibraryFile = {
  library: 'amqplib',
  integration: 'Amqplib',
  file: /\/amqplib\/lib\/(?:channel|callback)_model\.js$/,
  bindings: ['Channel', 'ConfirmChannel'],
  change({ Channel, ConfirmChannel }, { intercept }) {
    intercept(prototypeOf(ConfirmChannel), 'publish', 'amqplib.confirm');
    intercept(prototypeOf(Channel), 'publish', 'amqplib.publish');
    intercept(prototypeOf(Channel), 'consume', 'amqplib.consume');
    return undefined;
  },
};

/** The producers and consumers of kafkajs are objects made by its client, not classes. */
function changeCreated(
  target: Interceptable | undefined,
  name: string,
  change: (created: Interceptable, args: unknown[]) => void,
): void {
  const create = target?.[name];
  if (target === undefined || typeof create !== 'function') return;
  target[name] = function (this: unknown, ...args: unknown[]): unknown {
    const created = Reflect.apply(create, this, args) as Interceptable;
    change(created, args);
    return created;
  };
}

const kafkajs: LibraryFile = {
  library: 'kafkajs',
  integration: 'Kafkajs',
  file: /\/kafkajs\/src\/index\.js$/,
  bindings: ['default'],
  change({ default: kafka }, { ask, intercept }) {
    const interceptSends = (sender: Interceptable): void => {
      intercept(sender, 'send', 'kafkajs.send');
      intercept(sender, 'sendBatch', 'kafkajs.sendBatch');
    };
    changeCreated(prototypeOf(kafka), 'producer', (producer) => {
      interceptSends(producer);
      const { transaction } = producer as { transaction?: unknown };
      if (typeof transaction !== 'function') return;
      producer['transaction'] = async (...args: unknown[]) => {
        const started = (await Reflect.apply(transaction, producer, args)) as Interceptable;
        interceptSends(started);
        return started;
      };
    });
    changeCreated(prototypeOf(kafka), 'consumer', (consumer, [options]) => {
      const { run } = consumer as { run?: unknown };
      if (typeof run !== 'function') return;
      consumer['run'] = (...args: unknown[]) =>
        ask('kafkajs.run', run as AnyFunction, options, args);
    });
    return undefined;
  },
};

const bullmq: LibraryFile[] = [
  methods(
    {
      library: 'bullmq',
      integration: 'BullMQ',
      file: /\/bullmq\/dist\/(?:cjs|esm)\/classes\/queue\.js$/,
      bindings: ['Queue'],
    },
    { add: 'bullmq.add', addBulk: 'bullmq.addBulk' },
  ),
  methods(
    {
      library: 'bullmq',
      integration: 'BullMQ',
      file: /\/bullmq\/dist\/(?:cjs|esm)\/classes\/worker\.js$/,
      bindings: ['Worker'],
    },
    { callProcessJob: 'bullmq.process' },
  ),
];

const schedulers: LibraryFile[] = [
  methods(
    {
      library: 'cron',
      integration: 'Cron',
      file: /\/cron\/dist\/job\.js$/,
      bindings: ['CronJob'],
    },
    { addCallback: 'cron.callback' },
  ),
  {
    library: 'node-cron',
    integration: 'NodeCron',
    file: /\/node-cron\/(?:dist|src)\/node-cron\.c?js$/,
    bindings: ['schedule', 'createTask', 'nodeCron'],
    replaces: true,
    change({ schedule, createTask, nodeCron }, { intercept, interceptable }) {
      const replaced: Record<string, unknown> = {};
      for (const [name, create] of Object.entries({ schedule, createTask })) {
        if (typeof create !== 'function') continue;
        replaced[name] = interceptable(create as AnyFunction, 'node-cron.schedule');
        intercept(nodeCron as Interceptable | undefined, name, 'node-cron.schedule');
      }
      return replaced;
    },
  },
  methods(
    {
      library: 'node-schedule',
      integration: 'NodeSchedule',
      file: /\/node-schedule\/lib\/Job\.js$/,
      bindings: ['Job'],
    },
    { schedule: 'node-schedule.schedule', invoke: 'node-schedule.invoke' },
  ),
];

/** Every client of the AWS SDK sends with the class of one of these. */
const aws: LibraryFile[] = [
  {
    library: '@smithy/core',
    file: /\/@smithy\/core\/dist-(?:cjs|es)\/submodules\/client\/(?:index|smithy-client\/client)\.js$/,
  },
  {
    library: '@smithy/smithy-client',
    file: /\/@smithy\/smithy-client\/dist-(?:cjs|es)\/(?:index|client)\.js$/,
  },
].map((place) =>
  methods({ ...place, integration: 'Aws', bindings: ['Client'] }, { send: 'aws.send' }),
);

/** The functions a file exports, each asking the point of its name first. */
function functions(place: Place, points: Readonly<Record<string, string>>): LibraryFile {
  const names = Object.keys(points);
  return {
    ...place,
    bindings: names,
    change(declared, { interceptable }) {
      return Object.fromEntries(
        Object.entries(points).flatMap(([name, point]) => {
          const original = declared[name];
          return typeof original === 'function'
            ? [[name, interceptable(original as AnyFunction, point)]]
            : [];
        }),
      );
    },
  };
}

const FUNCTIONS = { library: 'firebase-functions', integration: 'Firebase' } as const;

const firebase: LibraryFile[] = [
  functions(
    {
      library: '@firebase/firestore',
      integration: 'Firebase',
      file: /\/@firebase\/firestore\/dist\/(?:lite\/)?(?:index|common-[\w-]+)\.node\.(?:mjs|cjs\.js)$/,
    },
    {
      addDoc: 'firestore.addDoc',
      setDoc: 'firestore.setDoc',
      updateDoc: 'firestore.updateDoc',
      deleteDoc: 'firestore.deleteDoc',
      getDoc: 'firestore.getDoc',
      getDocs: 'firestore.getDocs',
    },
  ),
  functions(
    { ...FUNCTIONS, file: /\/firebase-functions\/lib\/(?:esm\/)?common\/onInit\.m?js$/ },
    { withInit: 'firebase.run' },
  ),
  functions(
    {
      ...FUNCTIONS,
      file: /\/firebase-functions\/lib\/(?:esm\/)?(?:common\/providers\/(?:https|tasks)|v2\/providers\/scheduler)\.m?js$/,
    },
    {
      withErrorHandler: 'firebase.answered',
      onCallHandler: 'firebase.answered',
      onDispatchHandler: 'firebase.answered',
      onSchedule: 'firebase.answered',
    },
  ),
];

export const DATA_LIBRARIES: readonly LibraryFile[] = [
  ...postgres,
  postgresJs,
  neon,
  ...mysql,
  ...redis,
  mongodb,
  ...mongoose,
  tedious,
  ...clickhouse,
  ...pools,
  amqplib,
  kafkajs,
  ...bullmq,
  ...schedulers,
  ...aws,
  ...firebase,
];
