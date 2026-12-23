/** Requests to SQL Server made with tedious: a span each. */
import type { Client, Integration } from '@probara/error-core';
import { callSpan, followCallback, startCall } from './calls.js';
import { databaseCall, setRows, sqlCall, type Database } from './database.js';
import { instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';

interface Request {
  callback: AnyFunction;
  sqlTextOrProcedure?: unknown;
  /** The table of a bulk load. */
  table?: unknown;
}

interface Connection {
  config: {
    server?: unknown;
    options?: { port?: unknown; database?: unknown };
    authentication?: { options?: { userName?: unknown } };
  };
}

function databaseOf({ config }: Connection): Database {
  return {
    system: 'microsoft.sql_server',
    origin: 'auto.db.tedious',
    namespace: config.options?.database,
    user: config.authentication?.options?.userName,
    host: config.server,
    port: config.options?.port,
  };
}

const PROCEDURE = 'callProcedure';

function describe(connection: Connection, method: unknown, request: Request) {
  const database = databaseOf(connection);
  const { sqlTextOrProcedure: text, table } = request;
  if (typeof table === 'string') return databaseCall(database, `BULK INSERT ${table}`);
  if (method !== PROCEDURE) return sqlCall(database, text, 'mssql', 'tedious.request');
  const call = databaseCall(database, `EXECUTE ${String(text)}`);
  return {
    ...call,
    attributes: {
      ...call.attributes,
      'db.operation.name': 'EXECUTE',
      'db.stored_procedure.name': String(text),
      'db.query.summary': call.name,
    },
  };
}

function traceRequest(
  client: Client,
  method: string,
  original: AnyFunction,
  self: unknown,
  args: unknown[],
): unknown {
  const request = args[0] as Request;
  const run = (): unknown => Reflect.apply(original, self, args);
  if (typeof request.callback !== 'function') return run();
  const span = callSpan(client, () => describe(self as Connection, method, request));
  const { callback } = request;
  const followed = followCallback(client, span, callback, setRows);
  request.callback = function (this: unknown, ...given) {
    request.callback = callback;
    return Reflect.apply(followed, this, given);
  };
  return span === undefined ? run() : startCall(client, span, run);
}

/** Records the requests made with tedious, without their values. On by default while tracing is. */
export function tediousIntegration(): Integration {
  return instrumentation('Tedious', (client) => {
    const stops = [PROCEDURE, 'request'].map((method) =>
      onCall(`tedious.${method}`, (original, self, args) =>
        traceRequest(client, method, original, self, args),
      ),
    );
    return () => {
      for (const stop of stops) stop();
    };
  });
}
