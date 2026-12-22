/** Requests made with `fetch` or undici, through the channels undici publishes: a span each, and the trace. */
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { Socket } from 'node:net';
import { setHttpStatus, type Client, type RecordingSpan } from '@probara/error-core';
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

interface UndiciRequest {
  origin: string | URL;
  path: string;
  method: string;
  /** Names and values in turn; text lines before undici 6. */
  headers: (string | string[])[] | string;
  addHeader(name: string, value: string): unknown;
}

interface UndiciResponse {
  statusCode: number;
  statusText?: string;
  headers: readonly (Buffer | string)[];
}

const spans = new WeakMap<object, RecordingSpan>();

function headerAt(headers: readonly unknown[], name: string): number {
  for (let index = 0; index < headers.length; index += 2) {
    if (String(headers[index]).toLowerCase() === name) return index + 1;
  }
  return -1;
}

function headerValue(headers: UndiciRequest['headers'], name: string): string | undefined {
  if (typeof headers === 'string') {
    return new RegExp(`^${name}:[ \\t]*(.*?)\\r?$`, 'im').exec(headers)?.[1];
  }
  const at = headerAt(headers, name);
  return at === -1 ? undefined : String(headers[at]);
}

function setHeader(request: UndiciRequest, name: string, value: string): void {
  const { headers } = request;
  if (typeof headers !== 'string') {
    const at = headerAt(headers, name);
    if (at !== -1) {
      headers[at] = value;
      return;
    }
  } else if (headerValue(headers, name) !== undefined) {
    request.headers = headers.replace(
      new RegExp(`^(${name}:[ \\t]*).*?(\\r?)$`, 'im'),
      (_line, start: string, end: string) => `${start}${value}${end}`,
    );
    return;
  }
  request.addHeader(name, value);
}

function follow(client: Client, options: OutgoingOptions, request: UndiciRequest): void {
  const { method, path } = request;
  const url = /^https?:/i.test(path) ? path : `${String(request.origin).replace(/\/$/, '')}${path}`;
  if (method === 'CONNECT' || isLeftAlone(options, method, url)) return;
  const span = outgoingSpan(client, options, {
    method,
    url,
    origin: 'auto.http.node_fetch',
    attributes: { 'user_agent.original': headerValue(request.headers, 'user-agent') },
  });
  if (span !== undefined) spans.set(request, span);
  const current = (name: string): string | undefined => headerValue(request.headers, name);
  for (const [name, value] of propagatedHeaders(client, options, url, current, span)) {
    setHeader(request, name, value);
  }
}

/** What the channels publish: each the request, and of the rest only what it is about. */
interface UndiciMessage {
  request: UndiciRequest;
  socket: Socket;
  response: UndiciResponse;
  error: unknown;
}

export function instrumentUndici(client: Client, options: OutgoingOptions): () => void {
  const listeners: [channel: string, listener: (message: unknown) => void][] = [];
  const on = (channel: string, listener: (message: UndiciMessage) => void): void => {
    const guarded = (message: unknown): void => {
      attempt(() => {
        listener(message as UndiciMessage);
      });
    };
    subscribe(channel, guarded);
    listeners.push([channel, guarded]);
  };
  on('undici:request:create', ({ request }) => {
    if (currentClient() === client) follow(client, options, request);
  });
  on('undici:client:sendHeaders', ({ request, socket }) => {
    spans.get(request)?.setAttributes({
      'network.peer.address': socket.remoteAddress,
      'network.peer.port': socket.remotePort,
    });
  });
  on('undici:request:headers', ({ request, response }) => {
    const span = spans.get(request);
    if (span === undefined) return;
    setHttpStatus(span, response.statusCode);
    const { statusText, headers } = response;
    const size = headers[headerAt(headers, 'content-length')];
    span.setAttributes({
      'http.response.status_text':
        statusText === undefined || statusText === '' ? undefined : statusText.toUpperCase(),
      'http.response.body.size': size === undefined ? undefined : sizeOf(String(size)),
    });
  });
  on('undici:request:trailers', ({ request }) => {
    spans.get(request)?.end();
  });
  on('undici:request:error', ({ request, error }) => {
    const span = spans.get(request);
    if (span === undefined) return;
    failSpan(span, error);
    span.end();
  });
  return () => {
    for (const [channel, listener] of listeners) unsubscribe(channel, listener);
  };
}
