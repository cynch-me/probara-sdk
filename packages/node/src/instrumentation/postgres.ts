/** Queries to PostgreSQL made with pg and pg-pool: a span each. */
import type { Client, Integration, RecordingSpan } from '@probara/error-core';
import {
  callSpan,
  followCallback,
  followEvents,
  followPromise,
  isEmitter,
  isPromiseLike,
  startCall,
  stopAll,
  traceCalls,
  withLastCallback,
  type CallDescription,
} from './calls.js';
import { databaseCall, setRows, sqlCall, type Database } from './database.js';
import { instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';

export interface PostgresIntegrationOptions {
  /** Records no span for opening a connection or taking one from a pool. */
  ignoreConnectSpans?: boolean;
}

interface ConnectionOptions {
  host?: unknown;
  port?: unknown;
  database?: unknown;
  user?: unknown;
  connectionString?: unknown;
}

interface PgQuery {
  text?: unknown;
  submit?: unknown;
  callback?: unknown;
}

/** The libraries that speak to PostgreSQL as pg does, by the prefix of their points. */
const ORIGINS = { pg: 'auto.db.postgres', neon: 'auto.db.neon' } as const;

type Library = keyof typeof ORIGINS;

function databaseOf(library: Library, { host, port, database, user }: ConnectionOptions): Database {
  return { system: 'postgresql', origin: ORIGINS[library], namespace: database, user, host, port };
}

/** The URL of the database, without who connects to it. */
function withConnectionString(call: CallDescription): CallDescription {
  const {
    'server.address': host,
    'server.port': port,
    'db.namespace': name,
  } = call.attributes as Record<string, string | number | undefined>;
  if (host === undefined) return call;
  const url = `postgresql://${host}${port === undefined ? '' : `:${port}`}/${name ?? ''}`;
  return { ...call, attributes: { ...call.attributes, 'db.connection_string': url } };
}

function setRowCount(span: RecordingSpan, result: unknown): void {
  setRows(span, (result as { rowCount?: unknown } | null | undefined)?.rowCount);
}

/** `client.query`, which takes a text, an object or a query that runs itself, and maybe a callback. */
function traceQuery(
  client: Client,
  library: Library,
  original: AnyFunction,
  self: unknown,
  given: unknown[],
): unknown {
  const query = given[0] as PgQuery | string | null | undefined;
  const span = callSpan(client, () => {
    const { connectionParameters = {} } = self as { connectionParameters?: ConnectionOptions };
    const sql = typeof query === 'string' ? query : query?.text;
    return withConnectionString(
      sqlCall(databaseOf(library, connectionParameters), sql, 'standard', `${library}.query`),
    );
  });
  const follow = (callback: AnyFunction): AnyFunction =>
    followCallback(client, span, callback, setRowCount);
  const { args, hasCallback } = withLastCallback(given, follow);
  const own = typeof query === 'object' ? query?.callback : undefined;
  if (typeof own === 'function' && typeof query === 'object' && query !== null) {
    const callback = follow(own as AnyFunction);
    if (typeof query.submit === 'function') query.callback = callback;
    else args[0] = Object.create(query, { callback: { value: callback, enumerable: true } });
  }
  const run = (): unknown => Reflect.apply(original, self, args);
  if (span === undefined) return run();
  if (hasCallback || typeof own === 'function') return startCall(client, span, run);
  if (typeof (query as PgQuery | undefined)?.submit !== 'function') {
    return followPromise(client, span, run, setRowCount);
  }
  if (isEmitter(query)) followEvents(span, query);
  else if (!isPromiseLike(query)) span.end();
  return startCall(client, span, run);
}

function traceClients(
  client: Client,
  library: Library,
  { ignoreConnectSpans }: PostgresIntegrationOptions,
): (() => void)[] {
  const opening = (name: string, options: ConnectionOptions): CallDescription | undefined =>
    ignoreConnectSpans === true
      ? undefined
      : withConnectionString(databaseCall(databaseOf(library, options), name));
  return [
    onCall(`${library}.query`, (original, self, args) =>
      traceQuery(client, library, original, self, args),
    ),
    traceCalls(client, `${library}.connect`, (self) =>
      opening(
        `${library}.connect`,
        (self as { connectionParameters: ConnectionOptions }).connectionParameters,
      ),
    ),
    traceCalls(client, `${library}.pool`, (self) =>
      opening(`${library}-pool.connect`, (self as { options: ConnectionOptions }).options),
    ),
  ];
}

/**
 * Records the queries made with pg, without their values. On by default while tracing is; add it to
 * configure it.
 */
export function postgresIntegration(options: PostgresIntegrationOptions = {}): Integration {
  return instrumentation('Postgres', (client) => stopAll(traceClients(client, 'pg', options)));
}

/** A query over HTTP of the serverless driver of Neon, made each time it is awaited. */
interface NeonQuery {
  execute: AnyFunction;
}

interface NeonStatement {
  query?: unknown;
  sql?: unknown;
  toParameterizedQuery?: () => NeonStatement;
}

function neonStatement(given: unknown): unknown {
  const statement = given as NeonStatement;
  const { query, sql } = statement.toParameterizedQuery?.() ?? statement;
  return query ?? sql;
}

/**
 * Records the queries made with the serverless driver of Neon, over HTTP or a WebSocket, without
 * their values. On by default while tracing is.
 */
export function neonIntegration(options: PostgresIntegrationOptions = {}): Integration {
  return instrumentation('Neon', (client) => {
    const known = new WeakSet();
    const follow = (query: NeonQuery): void => {
      const { execute } = query;
      query.execute = function (...args) {
        const run = (): unknown => Reflect.apply(execute, this, args);
        const span = callSpan(client, () =>
          sqlCall(databaseOf('neon', {}), neonStatement(args[0]), 'standard', 'neon.query'),
        );
        return span === undefined ? run() : followPromise(client, span, run, setRowCount);
      };
    };
    return stopAll([
      ...traceClients(client, 'neon', options),
      onCall('neon.http', (original, self, args) => {
        const query = self as NeonQuery;
        if (!known.has(query)) {
          known.add(query);
          follow(query);
        }
        return Reflect.apply(original, self, args);
      }),
    ]);
  });
}
