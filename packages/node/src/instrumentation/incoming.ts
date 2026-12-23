/**
 * Requests to the servers of this process, over HTTP and HTTP/2: each runs in a scope and a trace of
 * its own, and is a segment that lasts until its response is closed.
 */
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { EventEmitter } from 'node:events';
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import http2 from 'node:http2';
import { syncBuiltinESMExports } from 'node:module';
import {
  RecordingSpan,
  TEST_CONTEXT_HEADER,
  isTracingEnabled,
  setHttpStatus,
  startSpanManual,
  traceHeaders,
  type Attributes,
  type Client,
  type Scope,
  type Span,
} from '@probara/error-core';
import {
  clientAddress,
  headerAttributes,
  requestData,
  requestInfo,
  urlAttributes,
} from '../privacy.js';
import { currentClient, requestBodySize, servedTunnel } from '../sdk.js';
import { serveTunnel } from '../tunnel.js';
import { INGEST_KEY_HEADER } from '../transport.js';
import { attempt, markServerSpan } from './lifecycle.js';
import { traceInServerTiming } from './server-timing.js';
import {
  setTestContext,
  setTrace,
  stateOf,
  traceOf,
  trackRequest,
  trackState,
  type RequestState,
} from './request.js';

/** The response of a request being served, over HTTP or HTTP/2. */
export interface ServedResponse extends EventEmitter {
  statusCode: number;
  statusMessage?: string;
  readonly headersSent: boolean;
  getHeaders(): OutgoingHttpHeaders;
}

export interface IncomingOptions {
  /** Requests that get no span: called with the path and query string, and the request. */
  ignoreIncomingRequests?: (urlPath: string, request: IncomingMessage) => boolean;
  /** Leaves out scripts, styles, fonts, images and files such as `robots.txt`: on unless false. */
  ignoreStaticAssets?: boolean;
  /** Records no span for the requests served; each still has a scope of its own. */
  disableIncomingRequestSpans?: boolean;
  /** Called with the span of each request served, before its handler runs. */
  onSpanCreated?: (span: Span, request: IncomingMessage, response: ServedResponse) => void;
  /** Called with the span of each request served, just before it ends. */
  onSpanEnd?: (span: Span, request: IncomingMessage, response: ServedResponse) => void;
}

const STATIC_ASSET =
  /\.(?:ico|png|jpe?g|gif|svg|css|m?js|woff2?|ttf|eot|webp|avif)$|\/(?:robots\.txt|sitemap\.xml|manifest\.json|browserconfig\.xml)$/i;

const LOCALHOST = /^(?:localhost|127(?:\.\d+){3}|\[?::1\]?|0\.0\.0\.0)$/i;

/** The most bytes of a request body read to add it to its span: a longer one is left out. */
const MAX_BODY_BYTES = 100_000;

const TEXT_BODY = /json|xml|text|x-www-form-urlencoded|graphql/i;

type Emit = (event: string | symbol, ...args: unknown[]) => boolean;

function headerOf(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function numberOf(value: string | number | string[] | undefined): number | undefined {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

function hostOf(request: IncomingMessage): string {
  const { headers, socket } = request;
  return (
    headerOf(headers, ':authority') ??
    headerOf(headers, 'host') ??
    `${socket.localAddress ?? 'localhost'}:${String(socket.localPort ?? '')}`
  );
}

function urlOf(request: IncomingMessage): string {
  const path = request.url ?? '/';
  if (/^https?:/i.test(path)) return path;
  const secure = (request.socket as { encrypted?: boolean }).encrypted === true;
  return `${secure ? 'https' : 'http'}://${hostOf(request)}${path}`;
}

function requestAttributes(client: Client, request: IncomingMessage, url: string): Attributes {
  const { headers, socket } = request;
  const collection = client.telemetry.dataCollection;
  const host = attempt(() => new URL(url)) ?? new URL('http://localhost');
  const address = collection.userInfo ? clientAddress(headers) : undefined;
  const peer = collection.userInfo ? socket.remoteAddress : undefined;
  return {
    'sentry.kind': 'server',
    'sentry.origin': 'auto.http.http_server',
    'sentry.segment.name.source': 'url',
    'http.request.method': request.method ?? 'GET',
    ...urlAttributes(url, collection.urlQueryParams),
    'server.address': host.hostname,
    'server.port': numberOf(host.port === '' ? undefined : host.port),
    'network.local.address': socket.localAddress,
    'network.local.port': socket.localPort,
    'network.peer.address': peer,
    'network.peer.port': socket.remotePort,
    'client.address': address ?? peer,
    'client.port': address === undefined ? socket.remotePort : undefined,
    'user.ip_address': address ?? peer,
    'network.transport': 'tcp',
    'network.protocol.name': 'http',
    'network.protocol.version': request.httpVersion,
    'user_agent.original': headerOf(headers, 'user-agent'),
    'http.request.body.size': numberOf(headers['content-length']),
    'sentry.is_localhost': LOCALHOST.test(host.hostname) ? true : undefined,
  };
}

function isIgnored(options: IncomingOptions, request: IncomingMessage): boolean {
  if (options.disableIncomingRequestSpans === true) return true;
  if (request.method === 'OPTIONS' || request.method === 'HEAD') return true;
  const path = request.url ?? '/';
  if (options.ignoreStaticAssets !== false && STATIC_ASSET.test(path.replace(/\?.*$/, ''))) {
    return true;
  }
  return attempt(() => options.ignoreIncomingRequests?.(path, request)) === true;
}

/** Reads the body as the app does, never by itself: `add` takes its chunks. */
function bodyCollector(request: IncomingMessage) {
  const type = headerOf(request.headers, 'content-type') ?? 'text/plain';
  if (requestBodySize() === 'none' || !TEXT_BODY.test(type)) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  return {
    add(chunk: unknown): void {
      const buffer =
        typeof chunk === 'string'
          ? Buffer.from(chunk)
          : chunk instanceof Uint8Array
            ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
            : undefined;
      if (buffer === undefined || size > MAX_BODY_BYTES) return;
      size += buffer.length;
      if (size > MAX_BODY_BYTES) chunks.length = 0;
      else chunks.push(buffer);
    },
    text(): string | undefined {
      if (chunks.length === 0) return undefined;
      const text = Buffer.concat(chunks).toString('utf8');
      const data = requestData(
        type.includes('urlencoded') ? Object.fromEntries(new URLSearchParams(text)) : text,
        requestBodySize(),
      );
      return typeof data === 'string' || data === undefined ? data : JSON.stringify(data);
    },
  };
}

function finishSpan(
  client: Client,
  span: RecordingSpan,
  response: ServedResponse,
  answered: boolean,
  hasStatusText: boolean,
): void {
  const { dataCollection } = client.telemetry;
  if (response.headersSent) {
    setHttpStatus(span, response.statusCode);
    span.setAttributes(headerAttributes('response', response.getHeaders(), dataCollection));
    const text = hasStatusText ? response.statusMessage : undefined;
    if (text !== undefined && text !== '') {
      span.setAttribute('http.response.status_text', text.toUpperCase());
    }
  }
  if (!answered) span.setStatus({ code: 2, message: 'cancelled' });
}

/** Watches what `emitter` emits from the scope of the request, where its listeners run too. */
function watch(
  emitter: EventEmitter,
  state: RequestState,
  seen: (event: string | symbol, value: unknown) => void,
): void {
  const emit = emitter.emit.bind(emitter) as Emit;
  const { client, scope } = state;
  const watched: Emit = (event, ...args) => {
    attempt(() => {
      seen(event, args[0]);
    });
    if (client.isolationScope === scope) return emit(event, ...args);
    return client.telemetry.scopes.run(state.inside, () => emit(event, ...args));
  };
  emitter.emit = watched as typeof emitter.emit;
}

function serve(
  client: Client,
  options: IncomingOptions,
  request: IncomingMessage,
  response: ServedResponse,
  handle: () => boolean,
): boolean {
  let handled: { result: boolean } | undefined;
  const run = (): boolean => {
    handled = { result: false };
    handled.result = handle();
    return handled.result;
  };
  const prepare = (scope: Scope): boolean => {
    const { headers } = request;
    const url = urlOf(request);
    const state: RequestState = { client, scope, inside: scope, closing: new Set() };
    trackState(request, state);
    trackRequest(scope, response);
    scope.setRequest(
      requestInfo(request.method ?? 'GET', url, headers, client.telemetry.dataCollection),
    );
    setTestContext(scope, headers[TEST_CONTEXT_HEADER]);
    setTrace(client, scope, traceOf(headers));
    const traced = isTracingEnabled(client.telemetry.options) && !isIgnored(options, request);
    if (!traced) {
      watch(request, state, () => undefined);
      watch(response, state, () => undefined);
      tellServed(client, request, response, undefined);
      return run();
    }
    return startSpanManual(
      {
        name: request.method ?? 'GET',
        op: 'http.server',
        attributes: requestAttributes(client, request, url),
      },
      (span) => {
        state.inside = client.scope;
        markServerSpan(span);
        traceInServerTiming(response, () =>
          client.telemetry.scopes.run(state.inside, () => traceHeaders(client)),
        );
        record(client, options, span, request, response, state);
        tellServed(client, request, response, span instanceof RecordingSpan ? span : undefined);
        return run();
      },
    );
  };
  try {
    return client.withIsolationScope(prepare);
  } catch (error) {
    if (handled !== undefined) throw error;
    return handle();
  }
}

/** Fills `span` while the request is served, and ends it with its response. */
function record(
  client: Client,
  options: IncomingOptions,
  span: Span,
  request: IncomingMessage,
  response: ServedResponse,
  state: RequestState,
): void {
  const recorded = span instanceof RecordingSpan ? span : undefined;
  const { dataCollection } = client.telemetry;
  const body =
    recorded !== undefined && dataCollection.httpBodies.includes('incomingRequest')
      ? bodyCollector(request)
      : undefined;
  recorded?.setAttributes(headerAttributes('request', request.headers, dataCollection));
  let answered = false;
  watch(request, state, (event, chunk) => {
    if (event === 'data') body?.add(chunk);
  });
  watch(response, state, (event) => {
    if (event === 'finish') answered = true;
    if (event === 'finish' || event === 'close') {
      for (const close of [...state.closing]) attempt(close);
    }
    if (event !== 'close' || recorded?.isRecording() !== true) return;
    attempt(() => {
      finishSpan(client, recorded, response, answered, request.httpVersionMajor === 1);
    });
    attempt(() => recorded.setAttribute('http.request.body.data', body?.text()));
    attempt(() => options.onSpanEnd?.(recorded, request, response));
    recorded.end();
  });
  if (recorded !== undefined) attempt(() => options.onSpanCreated?.(recorded, request, response));
}

export type ServedListener = (
  request: IncomingMessage,
  response: ServedResponse,
  span: RecordingSpan | undefined,
) => void;

const servedListeners = new WeakMap<Client, Set<ServedListener>>();

/** Calls `listener` in the scope of each request served, before its handler runs. */
export function onServed(client: Client, listener: ServedListener): () => void {
  const listeners = servedListeners.get(client) ?? new Set();
  servedListeners.set(client, listeners);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function tellServed(client: Client, ...served: Parameters<ServedListener>): void {
  for (const listener of servedListeners.get(client) ?? []) {
    attempt(() => {
      listener(...served);
    });
  }
}

const isolated = new WeakMap<object, Emit>();

/** Starts recording the requests of every server, those already listening included. */
export function instrumentIncoming(client: Client, options: IncomingOptions): () => void {
  const isolate = (server: EventEmitter): void => {
    if (isolated.get(server) === server.emit) return;
    const emit = server.emit.bind(server) as Emit;
    const wrapped: Emit = (event, ...args) => {
      const current = currentClient();
      const [request, response] = args;
      const passing = event === 'request' ? servedTunnel() : undefined;
      if (
        passing !== undefined &&
        serveTunnel(
          passing.tunnel,
          passing.dsn,
          request as IncomingMessage,
          response as ServedResponse,
        )
      ) {
        return true;
      }
      if (
        event !== 'request' ||
        current === undefined ||
        !active.has(current) ||
        INGEST_KEY_HEADER in (request as IncomingMessage).headers ||
        stateOf(request) !== undefined
      ) {
        return emit(event, ...args);
      }
      return serve(
        current,
        active.get(current) ?? {},
        request as IncomingMessage,
        response as ServedResponse,
        () => emit(event, ...args),
      );
    };
    server.emit = wrapped as typeof server.emit;
    isolated.set(server, wrapped);
  };
  const onRequest = (message: unknown): void => {
    attempt(() => {
      isolate((message as { server: EventEmitter }).server);
    });
  };
  const onStream = (message: unknown): void => {
    attempt(() => {
      const { stream } = message as { stream: { session?: { server?: EventEmitter } } };
      const server = stream.session?.server;
      if (server !== undefined) isolate(server);
    });
  };
  active.set(client, options);
  subscribe('http.server.request.start', onRequest);
  subscribe('http2.server.stream.created', onStream);
  const restoreHttp2 = isolateHttp2Servers(isolate);
  return () => {
    active.delete(client);
    unsubscribe('http.server.request.start', onRequest);
    unsubscribe('http2.server.stream.created', onStream);
    restoreHttp2();
  };
}

const active = new WeakMap<Client, IncomingOptions>();

const FIRST_MAJOR_WITH_HTTP2_CHANNELS = 24;

/** Isolates the HTTP/2 servers as they are created, where Node publishes nothing about them. */
function isolateHttp2Servers(isolate: (server: EventEmitter) => void): () => void {
  if (Number.parseInt(process.versions.node, 10) >= FIRST_MAJOR_WITH_HTTP2_CHANNELS) {
    return () => undefined;
  }
  const { createServer, createSecureServer } = http2;
  const isolating = <T extends (...args: never[]) => EventEmitter>(create: T): T =>
    ((...args: never[]) => {
      const server = create(...args);
      attempt(() => {
        isolate(server);
      });
      return server;
    }) as T;
  const patched = {
    createServer: isolating(createServer),
    createSecureServer: isolating(createSecureServer),
  };
  Object.assign(http2, patched);
  syncBuiltinESMExports();
  return () => {
    if (http2.createServer !== patched.createServer) return;
    Object.assign(http2, { createServer, createSecureServer });
    syncBuiltinESMExports();
  };
}
