/** GraphQL 16 and 17: a span for the parsing, validation and execution of each operation. */
import { tracingChannel } from 'node:diagnostics_channel';
import {
  RecordingSpan,
  getActiveSpan,
  startInactiveSpan,
  type Attributes,
  type Client,
  type Integration,
  type Scope,
} from '@probara/error-core';
import { requestData } from '../privacy.js';
import { currentClient, scopeStorage } from '../sdk.js';
import { recordingClient } from './framework.js';
import { attempt, instrumentation, serverSpan } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';

export interface GraphqlIntegrationOptions {
  /** Records no span for the resolver of each field: on unless false. */
  ignoreResolveSpans?: boolean;
  /** Leaves out the resolvers that only read a property of their parent: on unless false. */
  ignoreTrivialResolveSpans?: boolean;
  /** Adds the operation to the span of the request, as `sentry.graphql.operation`: on unless false. */
  useOperationNameForRootSpan?: boolean;
}

interface Token {
  kind: string;
  start: number;
  end: number;
  next?: Token | null;
}

interface OperationNode {
  kind: string;
  operation?: string;
  name?: { value: string };
}

interface DocumentNode {
  definitions?: readonly OperationNode[];
  loc?: { source: { body: string }; startToken?: Token };
}

interface ExecutionArgs {
  document?: DocumentNode;
  operationName?: string | null;
  variableValues?: Readonly<Record<string, unknown>> | null;
  /** The same, as the channels of graphql 17 name them. */
  rawVariableValues?: Readonly<Record<string, unknown>> | null;
}

interface FieldInfo {
  fieldName: string;
  fieldPath: string;
  fieldType: string;
  parentType: string;
}

type Phase = 'parse' | 'validate' | 'execute' | 'subscribe';

const LITERALS = new Set(['Int', 'Float', 'String', 'BlockString']);

/** The text of `document` with every number and string written in it replaced by `*`. */
function withoutLiterals(document: DocumentNode | undefined): string | undefined {
  const { source, startToken } = document?.loc ?? {};
  if (source === undefined || startToken === undefined) return undefined;
  let text = '';
  let from = 0;
  for (let token: Token | null | undefined = startToken; token; token = token.next) {
    if (!LITERALS.has(token.kind)) continue;
    text += source.body.slice(from, token.start);
    text += token.kind.endsWith('String') ? '"*"' : '*';
    from = token.end;
  }
  return text + source.body.slice(from);
}

function operationOf({ document, operationName }: ExecutionArgs): OperationNode | undefined {
  const operations = document?.definitions?.filter(({ kind }) => kind === 'OperationDefinition');
  return typeof operationName === 'string'
    ? operations?.find(({ name }) => name?.value === operationName)
    : operations?.[0];
}

function nameOnRequest(operation: string): void {
  const root = serverSpan();
  if (root === undefined) return;
  const known = root.attributes['sentry.graphql.operation'];
  const before = Array.isArray(known)
    ? (known as string[])
    : typeof known === 'string'
      ? [known]
      : [];
  root.setAttribute(
    'sentry.graphql.operation',
    before.length === 0 ? operation : [...before, operation],
  );
}

function phaseSpan(
  client: Client,
  options: GraphqlIntegrationOptions,
  phase: Phase,
  args: ExecutionArgs,
): RecordingSpan | undefined {
  const isRun = phase === 'execute' || phase === 'subscribe';
  const operation = isRun ? operationOf(args) : undefined;
  const type = operation?.operation;
  const { graphQL } = client.telemetry.dataCollection;
  const attributes: Attributes = {
    'sentry.origin': 'auto.graphql.graphql',
    'graphql.processing.type': phase,
    'graphql.operation.type': type,
    'graphql.operation.name': operation?.name?.value,
  };
  if (isRun && graphQL.document) attributes['graphql.document'] = withoutLiterals(args.document);
  const given = args.variableValues ?? args.rawVariableValues;
  if (isRun && graphQL.variables && given) {
    const variables = requestData(given, 'medium');
    attributes['graphql.variables'] =
      typeof variables === 'string' ? variables : JSON.stringify(variables);
  }
  if (type !== undefined && options.useOperationNameForRootSpan !== false) {
    const name = operation?.name?.value;
    nameOnRequest(name === undefined ? type : `${type} ${name}`);
  }
  return recorded({ name: `GraphQL ${type ?? phase}`, attributes });
}

function recorded(
  description: { name: string; attributes: Attributes },
  parentSpan?: RecordingSpan,
): RecordingSpan | undefined {
  const span = startInactiveSpan({
    ...description,
    op: 'graphql',
    ...(parentSpan === undefined ? {} : { parentSpan }),
  });
  return span instanceof RecordingSpan ? span : undefined;
}

/** The spans of the fields resolved in each execution, by their path. */
const fields = new WeakMap<object, Map<string, RecordingSpan>>();

/** A span inside that of the closest field above, though that one already ended. */
function fieldSpan(info: FieldInfo): RecordingSpan | undefined {
  const execution = getActiveSpan();
  if (!(execution instanceof RecordingSpan)) return undefined;
  const known = fields.get(execution) ?? new Map<string, RecordingSpan>();
  fields.set(execution, known);
  const path = info.fieldPath.split('.');
  let parent: RecordingSpan | undefined;
  while (parent === undefined && path.length > 1) {
    path.pop();
    parent = known.get(path.join('.'));
  }
  const attributes: Attributes = {
    'sentry.origin': 'auto.graphql.graphql',
    'graphql.processing.type': 'resolve',
    'graphql.field.name': info.fieldName,
    'graphql.field.path': info.fieldPath,
    'graphql.field.type': info.fieldType,
    'graphql.parent.name': info.parentType,
  };
  const span = recorded({ name: 'GraphQL resolve', attributes }, parent ?? execution);
  if (span !== undefined) known.set(info.fieldPath, span);
  return span;
}

function hasErrors(result: unknown): boolean {
  const errors = Array.isArray(result) ? result : (result as { errors?: unknown } | null)?.errors;
  return Array.isArray(errors) && errors.length > 0;
}

function finish(
  span: RecordingSpan,
  outcome: { error?: unknown; result?: unknown },
  phase: string,
) {
  if (outcome.error !== undefined) span.setStatus({ code: 2, message: 'internal_error' });
  else if (phase !== 'resolve' && hasErrors(outcome.result)) {
    span.setStatus({
      code: 2,
      message: phase === 'validate' ? 'invalid_argument' : 'internal_error',
    });
  }
  span.end();
}

function scopeWith(client: Client, span: RecordingSpan): Scope {
  return client.telemetry.scopes.forkThrough().setActiveSpan(span);
}

/** Runs `run` inside `span`, which ends once its promise settles. */
function runIn(client: Client, span: RecordingSpan | undefined, phase: string, run: () => unknown) {
  if (span === undefined) return run();
  return client.telemetry.scopes.run(scopeWith(client, span), () => {
    let result: unknown;
    try {
      result = run();
    } catch (error) {
      finish(span, { error }, phase);
      throw error;
    }
    if (!(result instanceof Promise)) {
      finish(span, { result }, phase);
      return result;
    }
    return result.then(
      (value: unknown) => {
        finish(span, { result: value }, phase);
        return value;
      },
      (error: unknown) => {
        finish(span, { error }, phase);
        throw error;
      },
    );
  });
}

/** Follows a channel graphql 17 publishes: `open` starts the span of what is about to run. */
function follow(
  client: Client,
  name: string,
  open: (context: object) => RecordingSpan | undefined,
): () => void {
  const channel = tracingChannel<object, object>(`graphql:${name}`);
  const storage = scopeStorage();
  const spans = new WeakMap<object, RecordingSpan>();
  const close = (context: object): void => {
    const span = spans.get(context);
    if (span === undefined || !('result' in context || 'error' in context)) return;
    spans.delete(context);
    finish(span, context, name);
  };
  const ignore = (): void => undefined;
  if (storage !== undefined) {
    channel.start.bindStore(storage, (context) => {
      const span = recordingClient() === client ? attempt(() => open(context)) : undefined;
      if (span === undefined) return storage.getStore() as Scope;
      spans.set(context, span);
      return scopeWith(client, span);
    });
  }
  const listeners = {
    start: ignore,
    end: close,
    asyncStart: ignore,
    asyncEnd: close,
    error: ignore,
  };
  channel.subscribe(listeners);
  return () => {
    channel.unsubscribe(listeners);
    if (storage !== undefined) channel.start.unbindStore(storage);
  };
}

interface ResolveInfo {
  fieldName: string;
  returnType: unknown;
  parentType: { name: string };
  path: { key: string | number; prev?: ResolveInfo['path'] };
}

type Resolver = (source: unknown, args: unknown, context: unknown, info: ResolveInfo) => unknown;

function pathOf(path: ResolveInfo['path'] | undefined): string {
  if (path === undefined) return '';
  const before = pathOf(path.prev);
  return before === '' ? String(path.key) : `${before}.${String(path.key)}`;
}

const tracedResolvers = new WeakSet<object>();

function tracedResolver(
  client: Client,
  resolver: Resolver,
  isTrivial: (source: unknown, info: ResolveInfo) => boolean,
): Resolver {
  if (tracedResolvers.has(resolver)) return resolver;
  const traced: Resolver = (source, args, context, info) => {
    const run = (): unknown => resolver(source, args, context, info);
    if (recordingClient() !== client || isTrivial(source, info)) return run();
    const span = attempt(() =>
      fieldSpan({
        fieldName: info.fieldName,
        fieldPath: pathOf(info.path),
        fieldType: String(info.returnType),
        parentType: info.parentType.name,
      }),
    );
    return runIn(client, span, 'resolve', run);
  };
  tracedResolvers.add(traced);
  return traced;
}

function propertyOf(source: unknown, { fieldName }: ResolveInfo): unknown {
  return (typeof source === 'object' && source !== null) || typeof source === 'function'
    ? (source as Record<string, unknown>)[fieldName]
    : undefined;
}

/** What graphql resolves a field without resolver with. */
const readProperty: Resolver = (source, args, context, info) => {
  const property = propertyOf(source, info);
  return typeof property === 'function'
    ? (source as Record<string, AnyFunction>)[info.fieldName]?.(args, context, info)
    : property;
};

interface GraphqlSchema {
  getTypeMap(): Record<string, { getFields?(): Record<string, { resolve?: Resolver }> }>;
}

const tracedSchemas = new WeakSet<object>();

/** The arguments of an execution of graphql 14 to 16, with its resolvers recorded. */
function withTracedResolvers(
  client: Client,
  options: GraphqlIntegrationOptions,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const schema = args['schema'] as GraphqlSchema;
  if (!tracedSchemas.has(schema)) {
    tracedSchemas.add(schema);
    for (const [name, type] of Object.entries(schema.getTypeMap())) {
      if (name.startsWith('__')) continue;
      for (const field of Object.values(type.getFields?.() ?? {})) {
        if (typeof field.resolve === 'function') {
          field.resolve = tracedResolver(client, field.resolve, () => false);
        }
      }
    }
  }
  const { fieldResolver } = args as { fieldResolver?: Resolver | null };
  const ignoresTrivial = options.ignoreTrivialResolveSpans !== false;
  return {
    ...args,
    fieldResolver: tracedResolver(
      client,
      fieldResolver ?? readProperty,
      (source, info) => ignoresTrivial && typeof propertyOf(source, info) !== 'function',
    ),
  };
}

const POSITIONS = [
  'schema',
  'document',
  'rootValue',
  'contextValue',
  'variableValues',
  'operationName',
  'fieldResolver',
  'typeResolver',
];

/** The arguments of `execute` as one object, which graphql 14 and 15 also take one by one. */
function namedArguments(args: unknown[]): Record<string, unknown> {
  const [first] = args;
  if (args.length === 1 && typeof first === 'object' && first !== null && 'document' in first) {
    return first;
  }
  return Object.fromEntries(args.map((value, index) => [POSITIONS[index] ?? '', value]));
}

/**
 * Records the parsing, validation and execution of each GraphQL operation. On by default while
 * tracing is; add it to configure it. Versions before 17 have to load after the SDK: start Node
 * with `--import @probara/node/register`.
 */
export function graphqlIntegration(options: GraphqlIntegrationOptions = {}): Integration {
  return instrumentation('GraphQL', (client) => {
    const tracesResolvers = options.ignoreResolveSpans === false;
    const phases: Phase[] = ['parse', 'validate', 'execute', 'subscribe'];
    const stops = phases.map((phase) =>
      follow(client, phase, (context) => phaseSpan(client, options, phase, context)),
    );
    if (tracesResolvers) {
      stops.push(
        follow(client, 'resolve', (context) => {
          const info = context as FieldInfo & { isDefaultResolver?: boolean };
          const isTrivial =
            info.isDefaultResolver === true && options.ignoreTrivialResolveSpans !== false;
          return isTrivial ? undefined : fieldSpan(info);
        }),
      );
    }
    for (const phase of phases) {
      stops.push(
        onCall(`graphql.${phase}`, (original, self, args) => {
          const plain = (): unknown => Reflect.apply(original, self, args);
          if (currentClient() !== client || recordingClient() === undefined) return plain();
          const isRun = phase === 'execute' || phase === 'subscribe';
          const named = attempt(() => (isRun ? namedArguments(args) : {})) ?? {};
          const span = attempt(() => phaseSpan(client, options, phase, named));
          const given =
            isRun && tracesResolvers
              ? attempt(() => [withTracedResolvers(client, options, named)])
              : undefined;
          return runIn(client, span, phase, () => Reflect.apply(original, self, given ?? args));
        }),
      );
    }
    return () => {
      for (const stop of stops) stop();
    };
  });
}
