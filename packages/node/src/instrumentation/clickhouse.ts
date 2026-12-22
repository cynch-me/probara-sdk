/** What the client of ClickHouse is asked: a span each. */
import type { Integration } from '@probara/error-core';
import { stopAll, traceCalls, type CallDescription } from './calls.js';
import { databaseCall, sqlCall, type Database } from './database.js';
import { instrumentation } from './lifecycle.js';

interface ClickHouseClient {
  connectionParams?: { url?: URL; database?: unknown };
}

function databaseOf(self: unknown): Database {
  const { url, database } = (self as ClickHouseClient).connectionParams ?? {};
  return {
    system: 'clickhouse',
    origin: 'auto.db.clickhouse',
    namespace: database,
    host: url?.hostname,
    port: url?.port,
  };
}

function describeInsert(database: Database, table: unknown): CallDescription {
  const call = databaseCall(database, `INSERT ${String(table)}`);
  return {
    ...call,
    attributes: {
      ...call.attributes,
      'db.query.summary': call.name,
      'db.operation.name': 'INSERT',
      'db.collection.name': String(table),
    },
  };
}

/** Records what ClickHouse is asked, without its values. On by default while tracing is. */
export function clickhouseIntegration(): Integration {
  return instrumentation('ClickHouse', (client) =>
    stopAll([
      traceCalls(client, 'clickhouse.query', (self, [given]) =>
        sqlCall(
          databaseOf(self),
          (given as { query?: unknown }).query,
          'clickhouse',
          'clickhouse.query',
        ),
      ),
      traceCalls(client, 'clickhouse.insert', (self, [given]) =>
        describeInsert(databaseOf(self), (given as { table?: unknown }).table),
      ),
    ]),
  );
}
