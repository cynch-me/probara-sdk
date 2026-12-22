/** Queries to PostgreSQL made with postgres.js: a span each. */
import type { Client, Integration, RecordingSpan } from '@probara/error-core';
import { callSpan, endCall, failCall, inside, stopAll } from './calls.js';
import { followChannel } from './channel.js';
import { databaseAttributes, databaseCall, setRows, sqlCall, type Database } from './database.js';
import { instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';

export interface PostgresJsIntegrationOptions {
  /** Records no span for opening a connection. */
  ignoreConnectSpans?: boolean;
}

interface Published {
  query?: unknown;
  database?: unknown;
  user?: unknown;
  host?: unknown;
  port?: unknown;
  count?: unknown;
}

const databaseOf = ({ database, user, host, port }: Published): Database => ({
  system: 'postgresql',
  origin: 'auto.db.postgresjs',
  namespace: database,
  user,
  host,
  port,
});

const queryCall = (published: Published) =>
  sqlCall(databaseOf(published), published.query, 'standard', 'postgresjs.query');

function follow(
  client: Client,
  channel: string,
  describe: (published: Published) => ReturnType<typeof databaseCall>,
): () => void {
  return followChannel(
    client,
    `postgres:${channel}`,
    (context) => callSpan(client, () => describe(context)),
    (span, outcome) => {
      if (outcome.error !== undefined) {
        failCall(span, outcome.error);
        return;
      }
      const published = outcome as Published;
      span.setAttributes(databaseAttributes(databaseOf(published)));
      setRows(span, published.count);
    },
  );
}

/** A query of the versions that do not publish their work, which knows its text once it is written. */
interface LazyQuery {
  executed: boolean;
  resolve: AnyFunction;
  reject: AnyFunction;
  statement?: { string?: unknown } | null;
}

function traceLazyQuery(client: Client, original: AnyFunction, self: unknown): unknown {
  const query = self as LazyQuery;
  const run = (): unknown => Reflect.apply(original, query, []);
  const span = query.executed ? undefined : callSpan(client, () => queryCall({}));
  if (span === undefined) return run();
  const name = (): void => {
    const call = queryCall({ query: query.statement?.string });
    span.updateName(call.name).setAttributes(call.attributes);
  };
  const settling = (settle: AnyFunction, end: (span: RecordingSpan, value: unknown) => void) =>
    function (this: unknown, value: unknown) {
      if (span.isRecording()) {
        name();
        end(span, value);
      }
      return Reflect.apply(settle, this, [value]);
    };
  query.resolve = settling(query.resolve, (ended, result) => {
    endCall(ended, result, (_span, rows) => {
      setRows(ended, (rows as Published | undefined)?.count);
    });
  });
  query.reject = settling(query.reject, failCall);
  return inside(client, span, run);
}

/** Records the queries made with postgres.js, without their values. On by default while tracing is. */
export function postgresJsIntegration({
  ignoreConnectSpans = false,
}: PostgresJsIntegrationOptions = {}): Integration {
  return instrumentation('PostgresJs', (client) =>
    stopAll([
      follow(client, 'query', queryCall),
      ...(ignoreConnectSpans
        ? []
        : [
            follow(client, 'connect', (published) =>
              databaseCall(databaseOf(published), 'postgresjs.connect'),
            ),
          ]),
      onCall('postgresjs.query', (original, self) => traceLazyQuery(client, original, self)),
    ]),
  );
}
