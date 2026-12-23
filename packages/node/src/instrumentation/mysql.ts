/** Queries to MySQL made with mysql and mysql2: a span each. */
import type { Client, Integration, RecordingSpan } from '@probara/error-core';
import {
  callSpan,
  failCall,
  followCallback,
  followEvents,
  inThisScope,
  isEmitter,
  startCall,
  stopAll,
  withLastCallback,
} from './calls.js';
import { followChannel } from './channel.js';
import { setRows, sqlCall, type Database } from './database.js';
import { instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';

type Library = 'mysql' | 'mysql2';

interface Config {
  host?: unknown;
  port?: unknown;
  database?: unknown;
  user?: unknown;
}

function databaseOf(library: Library, { host, port, database, user }: Config): Database {
  return { system: 'mysql', origin: `auto.db.${library}`, namespace: database, user, host, port };
}

function setRowCount(span: RecordingSpan, rows: unknown): void {
  if (Array.isArray(rows)) setRows(span, rows.length);
}

/** What a query is made with, or the query itself: a pool makes it before it has a connection. */
interface Command {
  sql?: unknown;
  /** The callback of a query of mysql. */
  _callback?: unknown;
  /** The callback of a query of mysql2. */
  onResult?: unknown;
}

function traceQuery(
  client: Client,
  library: Library,
  original: AnyFunction,
  self: unknown,
  given: unknown[],
): unknown {
  const [query] = given as [Command | string | null | undefined];
  const span = callSpan(client, () =>
    sqlCall(
      databaseOf(library, (self as { config: Config }).config),
      typeof query === 'string' ? query : query?.sql,
      'mysql',
      `${library}.query`,
    ),
  );
  const follow = (callback: AnyFunction): AnyFunction =>
    followCallback(client, span, callback, setRowCount);
  const { args, hasCallback } = withLastCallback(given, follow);
  const run = (): unknown => Reflect.apply(original, self, args);
  const command = (span === undefined ? run() : startCall(client, span, run)) as
    Command | undefined;
  if (hasCallback || command === undefined) return command;
  const property = library === 'mysql' ? '_callback' : 'onResult';
  const own = command[property];
  if (typeof own === 'function') command[property] = follow(own as AnyFunction);
  else if (span !== undefined && isEmitter(command)) followEvents(span, command);
  else span?.end();
  return command;
}

/** What waits for a connection of a pool goes on in the scope it asked for it in. */
function keepScope(client: Client, point: string): () => void {
  return onCall(point, (original, self, given) => {
    const { args } = withLastCallback(given, (callback) => inThisScope(client, callback));
    return Reflect.apply(original, self, args);
  });
}

function traceLibrary(client: Client, library: Library): (() => void)[] {
  return [
    onCall(`${library}.query`, (original, self, args) =>
      traceQuery(client, library, original, self, args),
    ),
    keepScope(client, `${library}.pool`),
  ];
}

/** Records the queries made with mysql, without their values. On by default while tracing is. */
export function mysqlIntegration(): Integration {
  return instrumentation('Mysql', (client) => stopAll(traceLibrary(client, 'mysql')));
}

interface PublishedQuery {
  query?: unknown;
  database?: unknown;
  serverAddress?: unknown;
  serverPort?: unknown;
}

/** Records the queries made with mysql2, without their values. On by default while tracing is. */
export function mysql2Integration(): Integration {
  return instrumentation('Mysql2', (client) => {
    const queries = ['mysql2:query', 'mysql2:execute'].map((channel) =>
      followChannel(
        client,
        channel,
        (context) => {
          const { query, database, serverAddress, serverPort } = context as PublishedQuery;
          return callSpan(client, () =>
            sqlCall(
              databaseOf('mysql2', { host: serverAddress, port: serverPort, database }),
              query,
              'mysql',
              'mysql2.query',
            ),
          );
        },
        (span, { error, result }) => {
          if (error === undefined) setRowCount(span, result);
          else failCall(span, error);
        },
      ),
    );
    const pool = followChannel(
      client,
      'mysql2:pool:connect',
      () => undefined,
      () => undefined,
    );
    return stopAll([...queries, pool, ...traceLibrary(client, 'mysql2')]);
  });
}
