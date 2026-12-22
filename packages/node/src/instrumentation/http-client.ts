/** Requests made with `node:http` and `node:https`: a span and a breadcrumb each, and the trace. */
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { errorMonitor } from 'node:events';
import { ClientRequest, type IncomingMessage } from 'node:http';
import { setHttpStatus, type Client, type RecordingSpan } from '@probara/error-core';
import { isHttpError, levelOf, sendHttpError } from '../fetch.js';
import { scrubUrl } from '../privacy.js';
import { currentClient } from '../sdk.js';
import { attempt } from './lifecycle.js';
import {
  failSpan,
  isLeftAlone,
  outgoingSpan,
  propagatedHeaders,
  sizeOf,
  type OutgoingOptions,
} from './outgoing.js';

export interface HttpClientOptions extends OutgoingOptions {
  /** Leaves a breadcrumb for each request: on unless false. */
  breadcrumbs?: boolean;
}

interface Pending {
  span: RecordingSpan | undefined;
  response?: IncomingMessage;
}

const pending = new WeakMap<ClientRequest, Pending>();

function urlOf(request: ClientRequest): string {
  const { path, protocol } = request;
  if (/^https?:/i.test(path)) return path;
  const host = request.getHeader('host');
  return `${protocol}//${typeof host === 'string' ? host : request.host}${path}`;
}

function follow(client: Client, options: HttpClientOptions, request: ClientRequest): void {
  if (pending.has(request)) return;
  const url = urlOf(request);
  const method = request.method.toUpperCase();
  const state: Pending = { span: undefined };
  pending.set(request, state);
  if (isLeftAlone(options, method, url)) return;
  const agent = request.getHeader('user-agent');
  const span = outgoingSpan(client, options, {
    method: request.method,
    url,
    origin: 'auto.http.client',
    attributes: { 'user_agent.original': typeof agent === 'string' ? agent : undefined },
  });
  state.span = span;
  if (!request.headersSent) {
    const current = (name: string): string | undefined => {
      const value = request.getHeader(name);
      return Array.isArray(value) ? value.join(',') : value === undefined ? value : String(value);
    };
    for (const [name, value] of propagatedHeaders(client, options, url, current, span)) {
      request.setHeader(name, value);
    }
  }
  const { scope } = client;
  request.once(errorMonitor, (error) => {
    failSpan(span, error);
  });
  request.once('close', () => {
    span?.end();
    if (currentClient() !== client) return;
    const status = state.response?.statusCode ?? null;
    const safeUrl = scrubUrl(url, client.telemetry.dataCollection.urlQueryParams);
    client.telemetry.scopes.run(scope, () => {
      if (options.breadcrumbs !== false) {
        client.addBreadcrumb({
          type: 'http',
          category: 'http',
          level: levelOf(status),
          data: { method, url: safeUrl, status_code: status },
        });
      }
      if (status !== null && isHttpError(client, url, status)) {
        sendHttpError(client, { url: safeUrl, method, status });
      }
    });
  });
}

function answered(request: ClientRequest, response: IncomingMessage): void {
  const state = pending.get(request);
  if (state === undefined) return;
  state.response = response;
  const { span } = state;
  if (span === undefined) return;
  const { statusCode, statusMessage, httpVersion, headers, socket } = response;
  if (statusCode !== undefined) setHttpStatus(span, statusCode);
  span.setAttributes({
    'http.response.status_text': statusMessage === '' ? undefined : statusMessage?.toUpperCase(),
    'http.response.body.size': sizeOf(headers['content-length']),
    'network.protocol.name': 'http',
    'network.protocol.version': httpVersion,
    'network.transport': 'tcp',
    'network.peer.address': socket.remoteAddress,
    'network.peer.port': socket.remotePort,
  });
}

const [MAJOR = 0, MINOR = 0] = process.versions.node.split('.').map(Number);

/** Older versions of Node say a request was made only once its headers left. */
export const PUBLISHES_CREATED_REQUESTS = MAJOR > 22 || (MAJOR === 22 && MINOR >= 12);

interface WithImplicitHeader {
  _implicitHeader: (this: ClientRequest) => void;
}

/** Calls `created` just before the headers of each request are written. */
function beforeHeaders(created: (request: ClientRequest) => void): () => void {
  const prototype = ClientRequest.prototype as unknown as WithImplicitHeader;
  const original = prototype._implicitHeader;
  const patched: WithImplicitHeader['_implicitHeader'] = function () {
    created(this);
    original.call(this);
  };
  prototype._implicitHeader = patched;
  return () => {
    if (prototype._implicitHeader === patched) prototype._implicitHeader = original;
  };
}

export function instrumentHttpClient(client: Client, options: HttpClientOptions): () => void {
  const created = (request: ClientRequest): void => {
    if (currentClient() !== client) return;
    attempt(() => {
      follow(client, options, request);
    });
  };
  const onCreated = (message: unknown): void => {
    created((message as { request: ClientRequest }).request);
  };
  const onResponse = (message: unknown): void => {
    const { request, response } = message as { request: ClientRequest; response: IncomingMessage };
    attempt(() => {
      answered(request, response);
    });
  };
  const restore = PUBLISHES_CREATED_REQUESTS ? undefined : beforeHeaders(created);
  if (restore === undefined) subscribe('http.client.request.created', onCreated);
  subscribe('http.client.response.finish', onResponse);
  return () => {
    restore?.();
    unsubscribe('http.client.request.created', onCreated);
    unsubscribe('http.client.response.finish', onResponse);
  };
}
