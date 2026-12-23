/** The requests being served: the scope and the span of each, shared by the middleware. */
import {
  parseTestContextHeader,
  propagationContextOf,
  type Client,
  type IncomingTrace,
  type Scope,
} from '@probara/error-core';
import { requestData, type RequestBodySize } from '../privacy.js';
import { currentClient, requestSessions } from '../sdk.js';
import { serverSpan } from './lifecycle.js';

export interface RequestState {
  readonly client: Client;
  /** The scope of the request: its isolation scope. */
  readonly scope: Scope;
  /** The scope its handler runs with, where its span is the active one. */
  inside: Scope;
  /** Called when its response finished or closed, just before its span ends. */
  readonly closing: Set<() => void>;
}

const states = new WeakMap<object, RequestState>();

export function trackState(request: object, state: RequestState): void {
  states.set(request, state);
}

/** The state of the Node `request` the running SDK already isolated, when it did. */
export function stateOf(request: unknown): RequestState | undefined {
  if (typeof request !== 'object' || request === null) return undefined;
  const state = states.get(request);
  return state !== undefined && state.client === currentClient() ? state : undefined;
}

/** Runs `callback` in the scope of the request, unless it already does. */
export function insideRequest<T>(state: RequestState, callback: () => T): T {
  const { client, scope, inside } = state;
  return client.isolationScope === scope
    ? callback()
    : client.telemetry.scopes.run(inside, callback);
}

/** The HTTP status an error asks for: `status`, `statusCode` or `status_code`. */
function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { status, statusCode, status_code } = error as Record<string, unknown>;
  for (const value of [status, statusCode, status_code]) {
    if (typeof value === 'number' && Number.isInteger(value)) return value;
  }
  return undefined;
}

/** Errors without a status, or with a 5xx status, are sent. */
export function isServerError(error: unknown): boolean {
  const status = statusOf(error);
  return status === undefined || status >= 500;
}

/** `<METHOD> <route>`: what a server error happened in. */
export function routeName(
  method: string | undefined,
  route: string | undefined,
): string | undefined {
  return route === undefined || route === ''
    ? undefined
    : `${(method ?? 'GET').toUpperCase()} ${route}`;
}

/** Names the request being served, its span and its next events, by the route that matched. */
export function nameRoute(
  client: Client,
  method: string | undefined,
  route: string | undefined,
): void {
  const name = routeName(method, route);
  if (name === undefined) return;
  client.updateScope((scope) => {
    scope.setTransactionName(name);
  });
  const root = serverSpan();
  if (root === undefined) return;
  root.setAttribute('http.route', route);
  if (root.attributes['sentry.segment.name.source'] === 'custom') return;
  root.updateName(name).setAttribute('sentry.segment.name.source', 'route');
}

/** Adds the request body to the request of `scope`, as much as `size` allows. */
export function setRequestData(scope: Scope, body: unknown, size: RequestBodySize): void {
  const request = scope.getRequest();
  const data = requestData(body, size);
  if (request !== undefined && data !== undefined) scope.setRequest({ ...request, data });
}

/** Continues in the request's scope the trace of the service that made it, or starts a new one. */
export function setTrace(client: Client, scope: Scope, headers: IncomingTrace): void {
  scope.setActiveSpan(null).setPropagationContext(propagationContextOf(client, headers));
}

/** The headers that name the trace of a Node request. */
export function traceOf(headers: Record<string, string | string[] | undefined>): IncomingTrace {
  return {
    sentryTrace: headers['sentry-trace'],
    baggage: headers['baggage'],
    traceparent: headers['traceparent'],
  };
}

/** `contexts.probara_test` of the request's scope, from the header a Probara reporter adds. */
export function setTestContext(scope: Scope, header: unknown): void {
  const context = parseTestContextHeader(header);
  if (context !== undefined) scope.setContext('probara_test', { ...context });
}

interface ResponseLike {
  once(event: 'finish' | 'close', listener: () => void): unknown;
}

function isResponse(response: unknown): response is ResponseLike {
  return (
    typeof response === 'object' &&
    response !== null &&
    typeof (response as { once?: unknown }).once === 'function'
  );
}

/** Counts the request as a session once its response finished or its connection closed. */
export function trackRequest(scope: Scope, response: unknown): void {
  const sessions = requestSessions();
  if (sessions === undefined || !isResponse(response)) return;
  sessions.start(scope);
  const end = (): void => {
    sessions.end(scope);
  };
  response.once('finish', end);
  response.once('close', end);
}
