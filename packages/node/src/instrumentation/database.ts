/** What the spans of the calls to a database say, whatever library makes them. */
import type { Attributes, RecordingSpan } from '@probara/error-core';
import type { CallDescription } from './calls.js';
import { describeSql, type SqlDialect } from './sql.js';

export interface Database {
  /** The `db.system.name` of the database. */
  system: string;
  origin: string;
  namespace?: unknown;
  user?: unknown;
  host?: unknown;
  port?: unknown;
}

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const portOf = (value: unknown): number | undefined => {
  const port = typeof value === 'string' && value !== '' ? Number(value) : value;
  return typeof port === 'number' && Number.isInteger(port) ? port : undefined;
};

export function databaseAttributes(database: Database): Attributes {
  const port = portOf(database.port);
  return {
    'sentry.origin': database.origin,
    'sentry.kind': 'client',
    'db.system.name': database.system,
    'db.namespace':
      typeof database.namespace === 'number'
        ? String(database.namespace)
        : textOf(database.namespace),
    'db.user': textOf(database.user),
    'server.address': textOf(database.host),
    'server.port': port,
  };
}

/** A call that is not a query, such as opening a connection. */
export function databaseCall(database: Database, name: string): CallDescription {
  return { name, op: 'db', attributes: databaseAttributes(database) };
}

/** A SQL query, named by its summary, or `fallback` when it cannot be read. */
export function sqlCall(
  database: Database,
  sql: unknown,
  dialect: SqlDialect,
  fallback: string,
): CallDescription {
  const call = databaseCall(database, fallback);
  if (typeof sql !== 'string' || sql === '') return call;
  const { text, summary, operation, collection } = describeSql(sql, dialect);
  return {
    ...call,
    name: summary ?? fallback,
    attributes: {
      ...call.attributes,
      'db.query.text': text,
      'db.query.summary': summary,
      'db.operation.name': operation,
      'db.collection.name': collection,
    },
  };
}

/** Adds how many rows a query answered with. */
export function setRows(span: RecordingSpan, count: unknown): void {
  if (typeof count === 'number') span.setAttribute('db.response.returned_rows', count);
}
