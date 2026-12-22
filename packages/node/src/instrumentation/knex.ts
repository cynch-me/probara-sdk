/** Queries made with knex: a span each, around the one of its driver. */
import type { Integration } from '@probara/error-core';
import { traceCalls } from './calls.js';
import { setRows, sqlCall, type Database } from './database.js';
import { instrumentation } from './lifecycle.js';
import type { SqlDialect } from './sql.js';

interface KnexClient {
  dialect?: unknown;
  config?: { connection?: unknown };
  connectionSettings?: Partial<
    Record<'host' | 'server' | 'port' | 'database' | 'filename' | 'user', unknown>
  >;
}

/** The system and the way to read the SQL of each dialect of knex. */
const DIALECTS: Readonly<Record<string, readonly [system: string, dialect: SqlDialect]>> = {
  postgresql: ['postgresql', 'standard'],
  mysql: ['mysql', 'mysql'],
  mssql: ['microsoft.sql_server', 'mssql'],
  sqlite3: ['sqlite', 'standard'],
  oracle: ['oracle.db', 'standard'],
};

function systemOf(dialect: unknown): readonly [string, SqlDialect] {
  const name = String(dialect);
  return DIALECTS[name] ?? [name, 'standard'];
}

function databaseOf(client: KnexClient): Database {
  const { host, server, port, database, filename, user } = client.connectionSettings ?? {};
  return {
    system: systemOf(client.dialect)[0],
    origin: 'auto.db.knex',
    namespace: database ?? filename,
    user,
    host: host ?? server,
    port,
  };
}

/**
 * Records the queries made with knex, without their values. The drivers this package follows have
 * their own spans, so it is not on by default: add it for the others.
 */
export function knexIntegration(): Integration {
  return instrumentation('Knex', (client) =>
    traceCalls(
      client,
      'knex.query',
      (self, [, query]) => {
        const knex = self as KnexClient;
        const sql = typeof query === 'string' ? query : (query as { sql?: unknown }).sql;
        return sqlCall(databaseOf(knex), sql, systemOf(knex.dialect)[1], 'knex.query');
      },
      (span, result) => {
        const { response } = result as { response?: { rowCount?: unknown } | unknown[] };
        setRows(span, Array.isArray(response) ? undefined : response?.rowCount);
      },
    ),
  );
}
