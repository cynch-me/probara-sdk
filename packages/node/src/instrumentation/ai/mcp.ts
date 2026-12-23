import {
  RecordingSpan,
  continueTrace,
  getActiveSpan,
  parseSentryTrace,
  parseTraceparent,
  startInactiveSpan,
  startNewTrace,
  traceHeaders,
  type Client,
  type Integration,
  type Span,
} from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { inside, stopAll } from '../calls.js';
import { attempt, instrumentation, serverSpan } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import { observe } from '../promises.js';
import {
  connectionAttributes,
  messageAttributes,
  resultAttributes,
  spanNameOf,
  type Connection,
} from './mcp-attributes.js';
import { canTrace, type Recording } from './model-call.js';
import { replaceMethod } from './provider.js';
import { methodOf, objectOf, stringOf, type Json } from './values.js';

const ORIGIN = 'auto.function.mcp_server';
const INTERNAL_ERROR = -32603;

export interface McpServerOptions {
  recordInputs?: boolean | undefined;
  recordOutputs?: boolean | undefined;
  getOAuthClientName?:
    ((authInfo: Readonly<Record<string, unknown>>) => string | undefined) | undefined;
}

type ErrorKind =
  | 'tool_execution'
  | 'resource_execution'
  | 'prompt_execution'
  | 'validation'
  | 'timeout'
  | 'protocol';

interface OpenRequest {
  span: RecordingSpan;
  method: string;
  recording: Recording;
}

interface Session extends Connection {
  options: McpServerOptions;
  isServer: boolean;
  open: Map<unknown, OpenRequest>;
}

const isServer = (protocol: unknown): boolean =>
  methodOf(protocol, 'getClientVersion') !== undefined;

function recordingOf(client: Client, options: McpServerOptions): Recording {
  const { inputs, outputs } = client.telemetry.dataCollection.mcp;
  return {
    inputs: options.recordInputs ?? inputs,
    outputs: options.recordOutputs ?? outputs,
  };
}

function withTrace(message: Json): Json {
  const client = currentClient();
  if (client === undefined || stringOf(message['method']) === undefined) return message;
  const params = objectOf(message['params']);
  const meta = objectOf(params['_meta']);
  if (meta['sentry-trace'] !== undefined || meta['traceparent'] !== undefined) return message;
  const baggage = stringOf(meta['baggage']);
  const headers = traceHeaders(client, { baggage });
  if (Object.keys(headers).length === 0) return message;
  const joined = [baggage, headers.baggage].filter((part) => part !== undefined).join(',');
  const own = { ...headers, ...(joined === '' ? {} : { baggage: joined }) };
  return { ...message, params: { ...params, _meta: { ...meta, ...own } } };
}

function inTraceOf<T>(params: Json, run: (local: Span | undefined) => T): T {
  const { 'sentry-trace': sentryTrace, baggage, traceparent } = objectOf(params['_meta']);
  const local = getActiveSpan();
  if (sentryTrace === undefined && traceparent === undefined) {
    return local === undefined ? startNewTrace(() => run(undefined)) : run(undefined);
  }
  return continueTrace({ sentryTrace, baggage, traceparent }, () => run(local));
}

function isCaller(local: Span, params: Json): boolean {
  const { 'sentry-trace': trace, traceparent } = objectOf(params['_meta']);
  const parent = parseSentryTrace(trace) ?? parseTraceparent(traceparent);
  return parent?.spanId === local.spanContext().spanId;
}

function openSpan(
  client: Client,
  session: Session,
  message: Json,
  extra: Json,
  local: Span | undefined,
  op: string,
): RecordingSpan | undefined {
  const method = stringOf(message['method']) ?? '';
  const params = objectOf(message['params']);
  const isRequest = op === 'mcp.server';
  const recording = recordingOf(client, session.options);
  const isSent = op === 'mcp.notification.server_to_client';
  const { getOAuthClientName } = session.options;
  const authInfo = extra['authInfo'];
  const id = message['id'];
  const described = attempt(() => ({
    ...connectionAttributes(client, session, params, extra, local),
    ...messageAttributes(
      client,
      method,
      params,
      recording,
      isSent ? recording.outputs : recording.inputs,
    ),
    'mcp.request.id': isRequest ? String(id) : undefined,
    'jsonrpc.request.id': isRequest ? String(id) : undefined,
    'mcp.auth.client.name':
      authInfo === undefined
        ? undefined
        : attempt(() => getOAuthClientName?.(authInfo as Readonly<Record<string, unknown>>)),
  }));
  const span = startInactiveSpan({
    name: spanNameOf(method, params),
    op,
    forceTransaction: isRequest,
    ...(local === undefined || isCaller(local, params)
      ? {}
      : { links: [{ context: local.spanContext() }] }),
    attributes: {
      'sentry.origin': isRequest ? ORIGIN : `${ORIGIN}.notification`,
      'sentry.segment.name.source': isRequest ? 'route' : undefined,
      ...described,
    },
  });
  return span instanceof RecordingSpan ? span : undefined;
}

function cancel(session: Session, id: unknown): void {
  session.open.get(id)?.span.setStatus({ code: 2, message: 'cancelled' }).end();
  session.open.delete(id);
}

function answered(session: Session, message: Json): void {
  const request = session.open.get(message['id']);
  if (request === undefined) return;
  session.open.delete(message['id']);
  const { span, method, recording } = request;
  attempt(() => {
    const error = message['error'];
    const result = objectOf(message['result']);
    if (method === 'initialize') {
      session.peer.version = stringOf(result['protocolVersion']);
      span.setAttribute('mcp.protocol.version', session.peer.version);
    }
    const attributes = resultAttributes(method, result, recording);
    if (error === undefined) span.setAttributes(attributes);
    else span.setAttribute('error.type', String(objectOf(error)['code']));
    if (error !== undefined || attributes['error.type'] !== undefined) {
      span.setStatus({ code: 2, message: 'internal_error' });
    }
  });
  span.end();
}

function received(
  client: Client,
  session: Session,
  message: Json,
  extra: Json,
  run: () => unknown,
) {
  const method = stringOf(message['method']);
  if (method === undefined) return run();
  const id = message['id'];
  const params = objectOf(message['params']);
  if (!session.isServer) return id === undefined ? run() : inTraceOf(params, run);
  if (method === 'initialize') session.peer.client = objectOf(params['clientInfo']);
  const isRequest = id !== undefined;
  const isolated = <T>(work: () => T): T =>
    isRequest && serverSpan() === undefined ? client.withIsolationScope(work) : work();
  return isolated(() =>
    inTraceOf(params, (local) => {
      const op = isRequest ? 'mcp.server' : 'mcp.notification.client_to_server';
      const span = openSpan(client, session, message, extra, local, op);
      if (span === undefined) return run();
      if (isRequest) {
        session.open.set(id, { span, method, recording: recordingOf(client, session.options) });
      }
      try {
        return inside(client, span, run);
      } finally {
        if (method === 'notifications/cancelled') cancel(session, params['requestId']);
        if (!isRequest) span.end();
      }
    }),
  );
}

function sent(session: Session, message: Json, options: Json, run: (message: Json) => unknown) {
  const client = currentClient();
  if (message['method'] === undefined) {
    answered(session, message);
    return run(message);
  }
  if (!session.isServer || message['id'] !== undefined || !canTrace(client)) {
    return run(attempt(() => withTrace(message)) ?? message);
  }
  const related = session.open.get(options['relatedRequestId'])?.span;
  const send = (): unknown => {
    const op = 'mcp.notification.server_to_client';
    const span = openSpan(client, session, message, {}, undefined, op);
    if (span === undefined) return run(message);
    try {
      return inside(client, span, () => run(attempt(() => withTrace(message)) ?? message));
    } finally {
      span.end();
    }
  };
  if (related !== undefined) return inside(client, related, send);
  return getActiveSpan() === undefined ? startNewTrace(send) : send();
}

const sessions = new WeakMap<object, Session>();
const starting = new WeakSet<object>();

function follow(session: Session): void {
  const transport = session.transport as Record<string, unknown>;
  sessions.set(transport, session);
  const { onmessage, onclose } = transport;
  if (typeof onmessage === 'function') {
    transport['onmessage'] = (...args: unknown[]): unknown => {
      const run = (): unknown => Reflect.apply(onmessage as AnyFunction, transport, args);
      const client = currentClient();
      return canTrace(client)
        ? received(client, session, objectOf(args[0]), objectOf(args[1]), run)
        : run();
    };
  }
  if (typeof onclose === 'function') {
    transport['onclose'] = (...args: unknown[]): unknown => {
      for (const id of session.open.keys()) cancel(session, id);
      return Reflect.apply(onclose as AnyFunction, transport, args);
    };
  }
  replaceMethod(transport, 'send', (original, self, args) => {
    const current = sessions.get(transport);
    const run = (message: unknown): unknown =>
      Reflect.apply(original, self, [message, ...args.slice(1)]);
    if (current === undefined || Array.isArray(args[0])) return run(args[0]);
    return sent(current, objectOf(args[0]), objectOf(args[1]), run);
  });
}

function connect(
  original: AnyFunction,
  self: unknown,
  args: unknown[],
  options: McpServerOptions,
): unknown {
  const [transport] = args;
  const start = methodOf(transport, 'start');
  if (start === undefined || starting.has(transport as object)) {
    return Reflect.apply(original, self, args);
  }
  const holder = transport as Record<string, unknown>;
  const own = Object.getOwnPropertyDescriptor(holder, 'start');
  const restore = (): void => {
    if (!starting.delete(holder)) return;
    if (own === undefined) delete holder['start'];
    else Object.defineProperty(holder, 'start', own);
  };
  starting.add(holder);
  Object.defineProperty(holder, 'start', {
    configurable: true,
    writable: true,
    value: (...given: unknown[]): unknown => {
      restore();
      attempt(() => {
        follow({
          protocol: self as object,
          transport: holder,
          peer: {},
          options,
          isServer: isServer(self),
          open: new Map(),
        });
      });
      return start.apply(holder, given);
    },
  });
  try {
    const connected = Reflect.apply(original, self, args);
    return methodOf(connected, 'then') === undefined
      ? connected
      : observe(connected, restore, restore);
  } catch (error) {
    restore();
    throw error;
  }
}

function kindOf(kind: ErrorKind, error: unknown): ErrorKind {
  const name = stringOf(objectOf(error)['name']) ?? '';
  if (/timeout/i.test(name)) return 'timeout';
  return /^\$?Zod|validation/i.test(name) ? 'validation' : kind;
}

function report(kind: ErrorKind, name: string | undefined, error: unknown): void {
  const client = currentClient();
  const code = objectOf(error)['code'];
  const isRefusal = typeof code === 'number' && code < 0 && code !== INTERNAL_ERROR;
  if (client === undefined || isRefusal) return;
  client.withScope((scope) => {
    scope.setContext('mcp', {
      error_type: kindOf(kind, error),
      ...(name === undefined ? {} : { name }),
    });
    client.captureException(error, { mechanism: { type: ORIGIN, handled: false } });
  });
}

const followed = new WeakSet<object>();

function withReport(handler: AnyFunction, kind: ErrorKind, name: string | undefined): AnyFunction {
  if (followed.has(handler)) return handler;
  const failed = (error: unknown): void => {
    attempt(() => {
      report(kind, name, error);
    });
  };
  const changed = function (this: unknown, ...args: unknown[]): unknown {
    try {
      const result = Reflect.apply(handler, this, args);
      return methodOf(result, 'then') === undefined
        ? result
        : observe(result, () => undefined, failed);
    } catch (error) {
      failed(error);
      throw error;
    }
  };
  followed.add(changed);
  return Object.defineProperties(changed, {
    name: { configurable: true, value: handler.name },
    length: { configurable: true, value: handler.length },
  });
}

const TASK_STEPS = ['createTask', 'getTask', 'getTaskResult'];

/** A handler of a tool that runs as a task: its steps run on the object the app gave. */
function taskWithReport(handler: object, kind: ErrorKind, name: string | undefined): object {
  const steps = TASK_STEPS.flatMap((step) => {
    const method = methodOf(handler, step);
    const run: AnyFunction = (...args) => method?.apply(handler, args);
    return method === undefined ? [] : [[step, { value: withReport(run, kind, name) }]];
  });
  return Object.create(handler, Object.fromEntries(steps) as PropertyDescriptorMap) as object;
}

function followedHandler(handler: unknown, kind: ErrorKind, name: string | undefined): unknown {
  if (typeof handler === 'function') return withReport(handler as AnyFunction, kind, name);
  return methodOf(handler, 'createTask') === undefined
    ? handler
    : taskWithReport(handler as object, kind, name);
}

function register(kind: ErrorKind) {
  return (original: AnyFunction, self: unknown, args: unknown[]): unknown => {
    const handler = args.at(-1);
    const followed =
      kind === 'protocol' && !isServer(self)
        ? handler
        : (attempt(() => followedHandler(handler, kind, stringOf(args[0]))) ?? handler);
    return Reflect.apply(
      original,
      self,
      followed === handler ? args : [...args.slice(0, -1), followed],
    );
  };
}

const REGISTERS: Readonly<Record<string, ErrorKind>> = {
  tool: 'tool_execution',
  registerTool: 'tool_execution',
  resource: 'resource_execution',
  registerResource: 'resource_execution',
  prompt: 'prompt_execution',
  registerPrompt: 'prompt_execution',
  setRequestHandler: 'protocol',
};

export function mcpIntegration(options: McpServerOptions = {}): Integration {
  return instrumentation('Mcp', () =>
    stopAll([
      onCall('mcp.connect', (original, self, args) => connect(original, self, args, options)),
      ...[...new Set(Object.values(REGISTERS))].map((kind) =>
        onCall(`mcp.${kind}`, register(kind)),
      ),
    ]),
  );
}

export function wrapMcpServer<T extends object>(server: T, options: McpServerOptions = {}): T {
  const inner = objectOf(server)['server'];
  const protocol = methodOf(inner, 'connect') === undefined ? server : inner;
  replaceMethod(protocol, 'connect', (original, self, args) =>
    connect(original, self, args, options),
  );
  for (const [name, kind] of Object.entries(REGISTERS)) {
    replaceMethod(kind === 'protocol' ? protocol : server, name, register(kind));
  }
  const tasks = attempt(() => objectOf(objectOf(server)['experimental'])['tasks']);
  replaceMethod(tasks, 'registerToolTask', register('tool_execution'));
  return server;
}
