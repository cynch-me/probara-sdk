/** Commands to MongoDB made with mongodb and mongoose: a span each. */
import type { Integration } from '@probara/error-core';
import { callSpan, failCall, stopAll, traceCalls, type CallDescription } from './calls.js';
import { followChannel } from './channel.js';
import { databaseCall, type Database } from './database.js';
import { instrumentation } from './lifecycle.js';

type Document = Record<string, unknown>;

/** The commands a driver sends for itself. */
const OWN_COMMANDS =
  /^(?:hello|ismaster|ping|buildinfo|sasl\w*|authenticate|getnonce|logout|killcursors|endsessions)$/i;

/** What each command carries that says nothing of what it asks. */
const OWN_FIELDS = new Set([
  'lsid',
  'txnNumber',
  'apiVersion',
  'apiStrict',
  'apiDeprecationErrors',
]);

const MAX_FIELDS = 200;

/** Copies the shape of a command: its fields and operators, and `?` for each value. */
class Shape {
  #fields = 0;

  of(value: unknown): unknown {
    if (Array.isArray(value)) {
      const shapes = value.slice(0, MAX_FIELDS).map((one) => this.of(one));
      return shapes.length > 0 && shapes.every((one) => one === '?') ? ['?'] : shapes;
    }
    const isPlain =
      value instanceof Map || (typeof value === 'object' && value !== null && isPlainObject(value));
    if (!isPlain) return '?';
    const shape: Document = {};
    for (const [key, one] of value instanceof Map ? value : Object.entries(value)) {
      if (this.#fields++ >= MAX_FIELDS) break;
      shape[String(key)] = this.of(one);
    }
    return shape;
  }
}

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

function shapeOf(command: Document, operation: string, collection: string | undefined): string {
  const shape = new Shape();
  const text: Document = {};
  for (const [key, value] of Object.entries(command)) {
    if (key.startsWith('$') || OWN_FIELDS.has(key)) continue;
    text[key] = key === operation && collection !== undefined ? collection : shape.of(value);
  }
  return JSON.stringify(text);
}

/** `host:port`, or the path of a socket, as a connection says it. */
function serverOf(address: unknown): Pick<Database, 'host' | 'port'> {
  const [, host, port] = /^(.*):(\d+)$/.exec(String(address)) ?? [];
  return host === undefined ? { host: address } : { host, port };
}

function describeCommand(
  address: unknown,
  namespace: unknown,
  command: Document,
): CallDescription | undefined {
  const [operation = ''] = Object.keys(command);
  if (operation === '' || OWN_COMMANDS.test(operation)) return undefined;
  const target = operation === 'getMore' ? command['collection'] : command[operation];
  const collection = typeof target === 'string' ? target : undefined;
  const call = databaseCall(
    {
      system: 'mongodb',
      origin: 'auto.db.mongo',
      namespace: (namespace as { db?: unknown } | undefined)?.db,
      ...serverOf(address),
    },
    collection === undefined ? operation : `${operation} ${collection}`,
  );
  return {
    ...call,
    attributes: {
      ...call.attributes,
      'db.query.text': shapeOf(command, operation, collection),
      'db.query.summary': call.name,
      'db.operation.name': operation,
      'db.collection.name': collection,
    },
  };
}

/** Records the commands made with mongodb, without their values. On by default while tracing is. */
export function mongoIntegration(): Integration {
  return instrumentation('Mongo', (client) =>
    traceCalls(client, 'mongodb.command', (self, [namespace, command]) =>
      describeCommand((self as { address?: unknown }).address, namespace, command as Document),
    ),
  );
}

interface Published {
  operation?: string;
  collection?: unknown;
  database?: unknown;
  serverAddress?: unknown;
  serverPort?: unknown;
}

function describeModel(published: Published, method?: string): CallDescription {
  const { collection, database, serverAddress, serverPort } = published;
  const operation = method ?? published.operation ?? 'exec';
  const call = databaseCall(
    {
      system: 'mongodb',
      origin: 'auto.db.mongoose',
      namespace: database,
      host: serverAddress,
      port: serverPort,
    },
    ['mongoose', collection, operation].filter((part) => typeof part === 'string').join('.'),
  );
  return {
    ...call,
    attributes: {
      ...call.attributes,
      'db.operation.name': operation,
      'db.collection.name': typeof collection === 'string' ? collection : undefined,
    },
  };
}

/** The channels of mongoose, each with the method it speaks of. */
const CHANNELS: Readonly<Record<string, string | undefined>> = {
  query: undefined,
  aggregate: 'aggregate',
  'model:save': 'save',
  'model:insertMany': 'insertMany',
  'model:bulkWrite': 'bulkWrite',
  'cursor:next': 'next',
};

interface Model {
  collection?: { name?: unknown };
  db?: { name?: unknown; host?: unknown; port?: unknown };
}

const publishedBy = (model: Model | undefined, operation?: string): Published => ({
  ...(operation === undefined ? {} : { operation }),
  collection: model?.collection?.name,
  database: model?.db?.name,
  serverAddress: model?.db?.host,
  serverPort: model?.db?.port,
});

/** Records what the models of mongoose are asked, around its commands. On by default while tracing is. */
export function mongooseIntegration(): Integration {
  return instrumentation('Mongoose', (client) => {
    const trace = (point: string, describe: (self: unknown) => CallDescription): (() => void) =>
      traceCalls(client, `mongoose.${point}`, describe);
    return stopAll([
      ...Object.entries(CHANNELS).map(([channel, method]) =>
        followChannel(
          client,
          `mongoose:${channel}`,
          (published) => callSpan(client, () => describeModel(published, method)),
          (span, { error }) => {
            if (error !== undefined) failCall(span, error);
          },
        ),
      ),
      trace('query', (self) => {
        const { model, op } = self as { model?: Model; op?: string };
        return describeModel(publishedBy(model, op));
      }),
      trace('aggregate', (self) =>
        describeModel(publishedBy((self as { _model?: Model })._model), 'aggregate'),
      ),
      trace('save', (self) =>
        describeModel(publishedBy((self as { constructor: Model }).constructor), 'save'),
      ),
      ...['insertMany', 'bulkWrite'].map((method) =>
        trace(method, (self) => describeModel(publishedBy(self as Model), method)),
      ),
    ]);
  });
}
