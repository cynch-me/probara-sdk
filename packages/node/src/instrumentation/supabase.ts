/** supabase-js: a span for each query and each call of its authentication, and their errors. */
import type { Attributes, Client, Integration, RecordingSpan } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import { methodOf, objectOf, stringOf, type Json } from './ai/values.js';
import { replaceMethod } from './ai/provider.js';
import { callSpan, followPromise, isPromiseLike, type CallDescription } from './calls.js';
import { attempt, instrumentation, known } from './lifecycle.js';

export interface SupabaseOptions {
  /**
   * Sends the filters and the bodies of the queries, and the details of their errors, which quote
   * values: only with `dataCollection.databaseQueryData` unless given.
   */
  sendOperationData?: boolean;
}

export interface SupabaseIntegrationOptions extends SupabaseOptions {
  /** What `createClient` returned. */
  supabaseClient: object;
}

const ORIGIN = 'auto.db.supabase';

const AUTH_METHODS = [
  'signUp',
  'signInAnonymously',
  'signInWithPassword',
  'signInWithOtp',
  'signInWithIdToken',
  'signInWithOAuth',
  'signInWithSSO',
  'signOut',
  'verifyOtp',
  'reauthenticate',
  'resend',
  'resetPasswordForEmail',
  'exchangeCodeForSession',
  'updateUser',
];

const ADMIN_METHODS = [
  'createUser',
  'deleteUser',
  'generateLink',
  'getUserById',
  'inviteUserByEmail',
  'listUsers',
  'updateUserById',
];

/** What its query builders hold once a query is built. */
interface Query {
  method?: unknown;
  headers?: unknown;
  url?: unknown;
  schema?: unknown;
  body?: unknown;
}

interface Operation {
  /** `select`, `insert`, `upsert`, `update`, `delete` or `rpc`. */
  name: string;
  /** The table, or the function an `rpc` calls. */
  target: string;
  schema: string | undefined;
  host: string;
  filters: string[];
  body: unknown;
}

/** The headers are an object in the first versions and `Headers` in the later ones. */
function headerOf(headers: unknown, name: string): string {
  if (headers instanceof Headers) return headers.get(name) ?? '';
  const own = Object.entries(objectOf(headers)).find(([key]) => key.toLowerCase() === name);
  return stringOf(own?.[1]) ?? '';
}

const OPERATIONS: Readonly<Record<string, string>> = {
  GET: 'select',
  HEAD: 'select',
  POST: 'insert',
  PATCH: 'update',
  DELETE: 'delete',
};

function operationOf(query: Query): Operation | undefined {
  const { url } = query;
  if (!(url instanceof URL)) return undefined;
  const path = url.pathname.split('/');
  const isRpc = path.at(-2) === 'rpc';
  const isUpsert = headerOf(query.headers, 'prefer').includes('resolution=');
  const verb = OPERATIONS[String(query.method)];
  const name = isRpc ? 'rpc' : verb === 'insert' && isUpsert ? 'upsert' : verb;
  if (name === undefined) return undefined;
  return {
    name,
    target: path.at(-1) ?? '',
    schema: stringOf(query.schema),
    host: url.hostname,
    filters: [...url.searchParams].map(([key, value]) => `${key}=${value}`),
    body: query.body,
  };
}

/** What the app asked to send of an operation, beyond its table. */
function dataOf({ filters, body }: Operation): Json {
  return {
    ...(filters.length === 0 ? {} : { query: filters }),
    ...(body === undefined || body === null ? {} : { body }),
  };
}

function describe(operation: Operation, data: Json): CallDescription {
  const { name, target, schema, host } = operation;
  const summary = `${name} ${target}`;
  const attributes: Attributes = {
    'sentry.origin': ORIGIN,
    'db.system.name': 'postgresql',
    'db.operation.name': name,
    'db.query.summary': summary,
    'db.collection.name': name === 'rpc' ? undefined : target,
    'db.namespace': schema,
    'server.address': host,
    'db.query': data['query'] as string[] | undefined,
    'db.body': data['body'] === undefined ? undefined : JSON.stringify(data['body']),
  };
  return { name: summary, op: 'db', attributes };
}

/** How many rows came back, when what came back is rows: `rpc` answers with any value. */
function rowsIn(name: string, data: unknown): number | undefined {
  if (Array.isArray(data)) return data.length;
  return name !== 'rpc' && typeof data === 'object' && data !== null ? 1 : undefined;
}

function capture(client: Client, error: unknown, type: string, context?: Json): void {
  const { message, code } = objectOf(error);
  let thrown = error;
  if (!(error instanceof Error)) {
    thrown = Object.assign(new Error(stringOf(message) ?? 'The query failed'), { code });
  }
  client.withScope((scope) => {
    if (context !== undefined) scope.setContext('supabase', context);
    client.captureException(thrown, { mechanism: { type, handled: false } });
  });
}

/** Follows `run`, whose promise resolves with `{ data, error }` also when it fails. */
function follow(
  client: Client,
  span: RecordingSpan | undefined,
  run: () => unknown,
  settled: (answer: Json, span: RecordingSpan | undefined) => void,
  rejected: (error: unknown) => void,
): unknown {
  const scope = client.scope;
  const inScope = (tell: () => void): void => {
    attempt(() => {
      client.telemetry.scopes.run(scope, tell);
    });
  };
  const watched = (): unknown => {
    const result = run();
    if (!isPromiseLike(result)) return result;
    return result.then(
      (answer) => {
        inScope(() => {
          settled(objectOf(answer), span);
        });
        return answer;
      },
      (error: unknown) => {
        inScope(() => {
          rejected(error);
        });
        throw error;
      },
    );
  };
  return span === undefined ? watched() : followPromise(client, span, watched);
}

function markFailed(span: RecordingSpan | undefined, error: unknown): void {
  const { code, name } = objectOf(error);
  span
    ?.setAttribute('error.type', stringOf(code) ?? stringOf(name) ?? 'Error')
    .setStatus({ code: 2, message: 'internal_error' });
}

function runQuery(client: Client, query: Query, options: SupabaseOptions, run: () => unknown) {
  const operation = attempt(() => operationOf(query));
  if (operation === undefined) return run();
  const sendsData = options.sendOperationData ?? client.telemetry.dataCollection.databaseQueryData;
  const data = sendsData ? dataOf(operation) : {};
  const { name, target } = operation;
  const type = `${ORIGIN}.postgres`;
  const span = callSpan(client, () => describe(operation, data));
  return follow(
    client,
    span,
    run,
    ({ status, error, data: rows }) => {
      if (error === null || error === undefined) {
        span?.setAttribute('db.response.returned_rows', rowsIn(name, rows));
      } else {
        const { code, details } = objectOf(error);
        markFailed(span, error);
        span?.setAttribute('db.response.status_code', stringOf(code));
        const told = { code: stringOf(code), details: sendsData ? details : undefined, ...data };
        capture(client, error, type, known(told));
      }
      client.addBreadcrumb({
        type: 'supabase',
        category: `db.${name}`,
        message: `${name} ${target}`,
        ...(sendsData ? { data: { status, ...data } } : {}),
      });
    },
    (error) => {
      capture(client, error, type, data);
    },
  );
}

/** The object of its chain that answers `then`: every query builder of the client inherits it. */
function builderOf(client: object): object | undefined {
  const table = methodOf(client, 'from')?.call(client, '_');
  let holder: unknown = methodOf(table, 'select')?.call(table);
  while (typeof holder === 'object' && holder !== null) {
    if (Object.hasOwn(holder, 'then')) return holder;
    holder = Object.getPrototypeOf(holder);
  }
  return undefined;
}

/** The options last given for the builders of each version of the library loaded. */
const optionsOf = new WeakMap<object, SupabaseOptions>();

/** Records what `client`, made by `createClient` of `@supabase/supabase-js`, asks; returns it. */
export function instrumentSupabaseClient<T extends object>(
  client: T,
  options: SupabaseOptions = {},
): T {
  attempt(() => {
    const builder = builderOf(client);
    if (builder === undefined) return;
    optionsOf.set(builder, options);
    replaceMethod(builder, 'then', (original, self, args) => {
      const current = currentClient();
      if (current === undefined) return Reflect.apply(original, self, args);
      const answered = runQuery(current, self as Query, optionsOf.get(builder) ?? {}, () =>
        Reflect.apply(original, self, []),
      ) as Promise<unknown>;
      return answered.then(...(args as Parameters<Promise<unknown>['then']>));
    });
  });
  const { auth } = client as { auth?: { admin?: unknown } };
  const authentication = [
    [auth, 'auth', AUTH_METHODS],
    [attempt(() => auth?.admin), 'auth.admin', ADMIN_METHODS],
  ] as const;
  for (const [holder, prefix, names] of authentication) {
    for (const method of names) {
      const name = `${prefix}.${method}`;
      attempt(() => {
        replaceMethod(holder, method, (original, self, args) =>
          signIn(name, () => Reflect.apply(original, self, args)),
        );
      });
    }
  }
  return client;
}

function signIn(name: string, run: () => unknown): unknown {
  const client = currentClient();
  if (client === undefined) return run();
  const span = callSpan(client, () => ({
    name,
    op: 'db',
    attributes: {
      'sentry.origin': ORIGIN,
      'db.system.name': 'postgresql',
      'db.operation.name': name,
    },
  }));
  const failed = (error: unknown): void => {
    markFailed(span, error);
    capture(client, error, `${ORIGIN}.auth`);
  };
  return follow(
    client,
    span,
    run,
    ({ error }) => {
      if (error !== null && error !== undefined) failed(error);
    },
    failed,
  );
}

/**
 * Records the queries of `supabaseClient` and the calls of its authentication, and sends the errors
 * they answer with. Not on by default: add it to `integrations` with your client.
 */
export function supabaseIntegration({
  supabaseClient,
  ...options
}: SupabaseIntegrationOptions): Integration {
  return instrumentation('Supabase', () => {
    instrumentSupabaseClient(supabaseClient, options);
    return () => undefined;
  });
}
