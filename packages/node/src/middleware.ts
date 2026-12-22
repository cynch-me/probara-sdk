/**
 * Request middleware for Express, Hono and Fastify: each request runs in a scope of its own,
 * carrying the request (scrubbed), the trace (`sentry-trace`, `baggage`) and the replay id of the browser that made it, and the errors it
 * throws are sent unless their status is below 500. The response names the first event sent.
 */
import { AsyncResource } from 'node:async_hooks';
import {
  parseTestContextHeader,
  REPLAY_EVENT_HEADER as REPLAY_EVENT_HEADER_NAME,
  REPLAY_ID_HEADER,
  TEST_CONTEXT_HEADER,
  propagationContextOf,
  type Client,
  type IncomingTrace,
  type Scope,
} from '@probara/error-core';
import { requestData, requestInfo } from './privacy.js';
import {
  EXPOSE_HEADERS,
  answerHeaders,
  answerResponse,
  exposedHeaders,
  linkReplay,
} from './replay-link.js';
import { currentClient, requestBodySize, requestSessions } from './sdk.js';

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
function isServerError(error: unknown): boolean {
  const status = statusOf(error);
  return status === undefined || status >= 500;
}

interface ExpressRequestLike {
  method?: string;
  originalUrl?: string;
  url?: string;
  protocol?: string;
  headers: Record<string, string | string[] | undefined>;
  /** The router the route is mounted on, such as `/orders`. */
  baseUrl?: string;
  /** The route that matched, set by Express once routing reached it. */
  route?: { path?: unknown };
  body?: unknown;
}

type ExpressNext = (error?: unknown) => void;

function expressUrl(request: ExpressRequestLike): string {
  const host = request.headers['host'];
  const path = request.originalUrl ?? request.url ?? '/';
  return typeof host === 'string' ? `${request.protocol ?? 'http'}://${host}${path}` : path;
}

/** `<METHOD> <route>`: what a server error happened in. */
function routeName(method: string | undefined, route: string | undefined): string | undefined {
  return route === undefined || route === ''
    ? undefined
    : `${(method ?? 'GET').toUpperCase()} ${route}`;
}

/**
 * The path the route's router is mounted on: `baseUrl` inside the router, or else the request
 * path without as many trailing segments as the route has, as Express resets `baseUrl` once the
 * request leaves the router.
 */
function mountPath(request: ExpressRequestLike, route: string): string {
  if (request.baseUrl !== undefined && request.baseUrl !== '') return request.baseUrl;
  if (/[*()?+]/.test(route)) return '';
  const path = (request.originalUrl ?? request.url ?? '').split('?')[0] ?? '';
  const segments = path.split('/').filter((segment) => segment !== '');
  const routeSegments = route.split('/').filter((segment) => segment !== '');
  const prefix = segments.slice(0, Math.max(0, segments.length - routeSegments.length));
  return prefix.length === 0 ? '' : `/${prefix.join('/')}`;
}

function expressRoute(request: ExpressRequestLike): string | undefined {
  const path = request.route?.path;
  return typeof path === 'string'
    ? routeName(request.method, `${mountPath(request, path)}${path}`)
    : undefined;
}

/** Adds the request body to the request of `scope`, as much as `maxRequestBodySize` allows. */
function setRequestData(scope: Scope, body: unknown): void {
  const request = scope.getRequest();
  const data = requestData(body, requestBodySize());
  if (request !== undefined && data !== undefined) scope.setRequest({ ...request, data });
}

/** Continues in the request's scope the trace of the service that made it, or starts a new one. */
function setTrace(client: Client, scope: Scope, headers: IncomingTrace): void {
  scope.setActiveSpan(null).setPropagationContext(propagationContextOf(client, headers));
}

/** The headers that name the trace of a Node request. */
function traceOf(headers: Record<string, string | string[] | undefined>): IncomingTrace {
  return {
    sentryTrace: headers['sentry-trace'],
    baggage: headers['baggage'],
    traceparent: headers['traceparent'],
  };
}

/** `contexts.probara_test` of the request's scope, from the header a Probara reporter adds. */
function setTestContext(scope: Scope, header: unknown): void {
  const context = parseTestContextHeader(header);
  if (context !== undefined) scope.setContext('probara_test', { ...context });
}

/** The first Express middleware: runs the rest of the request in a scope of its own. */
export function probaraRequestHandler(): (
  request: ExpressRequestLike,
  response: unknown,
  next: ExpressNext,
) => void {
  return (request, response, next) => {
    const client = currentClient();
    if (client === undefined) {
      next();
      return;
    }
    client.withIsolationScope((scope) => {
      trackRequest(scope, response);
      try {
        scope.setRequest(
          requestInfo(
            request.method ?? 'GET',
            expressUrl(request),
            request.headers,
            client.telemetry.dataCollection,
          ),
        );
        setTestContext(scope, request.headers[TEST_CONTEXT_HEADER]);
        setTrace(client, scope, traceOf(request.headers));
        linkReplay(scope, request.headers[REPLAY_ID_HEADER], (eventId) => {
          answerResponse(response, eventId);
        });
      } catch {
        // A request that cannot be read still runs.
      }
      next();
    });
  };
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
function trackRequest(scope: Scope, response: unknown): void {
  const sessions = requestSessions();
  if (sessions === undefined || !isResponse(response)) return;
  sessions.start(scope);
  const end = (): void => {
    sessions.end(scope);
  };
  response.once('finish', end);
  response.once('close', end);
}

export interface ErrorHandlerOptions {
  /** Whether an error is sent: errors without a status or with a 5xx status unless given. */
  shouldHandleError?: (error: unknown) => boolean;
}

/** The Express error middleware, after the routes: sends the error, then passes it on. */
export function probaraErrorHandler(
  options: ErrorHandlerOptions = {},
): (error: unknown, request: ExpressRequestLike, response: unknown, next: ExpressNext) => void {
  const shouldHandle = options.shouldHandleError ?? isServerError;
  return (error, request, _response, next) => {
    const client = currentClient();
    if (client !== undefined && shouldHandle(error)) {
      client.withScope((scope) => {
        try {
          const transaction = expressRoute(request);
          if (transaction !== undefined) scope.setTransactionName(transaction);
          setRequestData(scope, request.body);
        } catch {
          scope.setTransactionName(undefined);
        }
        client.captureException(error, { mechanism: { type: 'express', handled: false } });
      });
    }
    next(error);
  };
}

interface HonoRoute {
  method: string;
  path: string;
}

interface HonoContextLike {
  req: {
    raw: Request;
    matchedRoutes?: readonly HonoRoute[];
    bodyCache?: Partial<Record<'json' | 'text', unknown>>;
  };
  res: Response;
  error?: Error | undefined;
}

function answerHono(context: HonoContextLike, eventId: string): void {
  try {
    answerHeaders(context.res.headers, eventId);
  } catch {
    context.res = new Response(context.res.body, context.res);
    answerHeaders(context.res.headers, eventId);
  }
}

function honoRoute(context: HonoContextLike): string | undefined {
  const routes = context.req.matchedRoutes ?? [];
  const route = [...routes].reverse().find((candidate) => candidate.method !== 'ALL');
  return route === undefined ? undefined : routeName(context.req.raw.method, route.path);
}

/** The body the handler read, from Hono's cache: the request stream is never read again. */
async function honoBody(context: HonoContextLike): Promise<unknown> {
  const cache = context.req.bodyCache;
  if (cache === undefined) return undefined;
  try {
    return await (cache.json ?? cache.text);
  } catch {
    return undefined;
  }
}

/** The Hono middleware: `app.use(probaraHono())` first; `app.onError` still answers. */
export function probaraHono(
  options: ErrorHandlerOptions = {},
): (context: HonoContextLike, next: () => Promise<void>) => Promise<void> {
  const shouldHandle = options.shouldHandleError ?? isServerError;
  return async (context, next) => {
    const client = currentClient();
    if (client === undefined) {
      await next();
      return;
    }
    await client.withIsolationScope(async (scope) => {
      const sessions = requestSessions();
      sessions?.start(scope);
      let linkedEvent: string | undefined;
      try {
        try {
          const { method, url, headers } = context.req.raw;
          scope.setRequest(requestInfo(method, url, headers, client.telemetry.dataCollection));
          setTestContext(scope, headers.get(TEST_CONTEXT_HEADER));
          setTrace(client, scope, {
            sentryTrace: headers.get('sentry-trace'),
            baggage: headers.get('baggage'),
            traceparent: headers.get('traceparent'),
          });
          linkReplay(scope, headers.get(REPLAY_ID_HEADER), (eventId) => {
            linkedEvent = eventId;
          });
        } catch {
          // A request that cannot be read still runs.
        }
        const capture = async (error: unknown): Promise<void> => {
          const transaction = honoRoute(context);
          const body = await honoBody(context);
          client.withScope((errorScope) => {
            if (transaction !== undefined) errorScope.setTransactionName(transaction);
            setRequestData(errorScope, body);
            client.captureException(error, { mechanism: { type: 'hono', handled: false } });
          });
        };
        try {
          await next();
        } catch (error) {
          if (shouldHandle(error)) await capture(error);
          throw error;
        }
        if (context.error !== undefined && shouldHandle(context.error)) {
          await capture(context.error);
        }
        if (linkedEvent !== undefined) answerHono(context, linkedEvent);
      } finally {
        sessions?.end(scope);
      }
    });
  };
}

interface FastifyRequestLike {
  method: string;
  url: string;
  protocol?: string;
  headers: Record<string, string | string[] | undefined>;
  /** The route that matched: `url` is its path, such as `/orders/:id`. */
  readonly routeOptions?: { readonly url?: string | undefined };
  body?: unknown;
}

interface FastifyReplyLike {
  readonly raw: unknown;
  /** True once the reply was sent or hijacked. */
  readonly sent: boolean;
  header(name: string, value: string): unknown;
  getHeader(name: string): unknown;
}

type HookDone = (error?: Error) => void;

interface FastifyInstanceLike {
  addHook(
    name: 'onRequest' | 'preValidation',
    hook: (request: FastifyRequestLike, reply: FastifyReplyLike, done: HookDone) => void,
  ): unknown;
  addHook(
    name: 'onError',
    hook: (
      request: FastifyRequestLike,
      reply: FastifyReplyLike,
      error: Error,
      done: () => void,
    ) => void,
  ): unknown;
}

interface FastifyRequestState {
  /** Re-enters the request's scope where Fastify lost it, as after reading the body. */
  resource: AsyncResource;
}

const fastifyRequests = new WeakMap<object, FastifyRequestState>();

function fastifyUrl(request: FastifyRequestLike): string {
  const host = request.headers['host'];
  return typeof host === 'string'
    ? `${request.protocol ?? 'http'}://${host}${request.url}`
    : request.url;
}

function answerFastify(reply: FastifyReplyLike, eventId: string): void {
  if (reply.sent) {
    answerResponse(reply.raw, eventId);
    return;
  }
  if ((reply.raw as { headersSent?: unknown }).headersSent === true) return;
  reply.header(REPLAY_EVENT_HEADER_NAME, eventId);
  reply.header(EXPOSE_HEADERS, exposedHeaders(reply.getHeader(EXPOSE_HEADERS)));
}

function fastifyPlugin(
  instance: FastifyInstanceLike,
  options: ErrorHandlerOptions | undefined,
  done: (error?: Error) => void,
): void {
  const shouldHandle = options?.shouldHandleError ?? isServerError;
  instance.addHook('onRequest', (request, reply, next) => {
    const client = currentClient();
    if (client === undefined) {
      next();
      return;
    }
    client.withIsolationScope((scope) => {
      fastifyRequests.set(request, { resource: new AsyncResource('probara.request') });
      trackRequest(scope, reply.raw);
      try {
        scope.setRequest(
          requestInfo(
            request.method,
            fastifyUrl(request),
            request.headers,
            client.telemetry.dataCollection,
          ),
        );
        const transaction = routeName(request.method, request.routeOptions?.url);
        if (transaction !== undefined) scope.setTransactionName(transaction);
        setTestContext(scope, request.headers[TEST_CONTEXT_HEADER]);
        setTrace(client, scope, traceOf(request.headers));
        linkReplay(scope, request.headers[REPLAY_ID_HEADER], (eventId) => {
          answerFastify(reply, eventId);
        });
      } catch {
        // A request that cannot be read still runs.
      }
      next();
    });
  });
  instance.addHook('preValidation', (request, _reply, next) => {
    const state = fastifyRequests.get(request);
    if (state === undefined) {
      next();
      return;
    }
    state.resource.runInAsyncScope(() => {
      const client = currentClient();
      if (client !== undefined) {
        try {
          setRequestData(client.isolationScope, request.body);
        } catch {
          next();
          return;
        }
      }
      next();
    });
  });
  instance.addHook('onError', (request, _reply, error, next) => {
    const client = currentClient();
    if (client !== undefined && shouldHandle(error)) {
      const capture = (): void => {
        client.captureException(error, { mechanism: { type: 'fastify', handled: false } });
      };
      const state = fastifyRequests.get(request);
      if (state === undefined) capture();
      else state.resource.runInAsyncScope(capture);
    }
    next();
  });
  done();
}

/**
 * The Fastify plugin: `await app.register(probaraFastify)` before the routes. Its hooks apply to
 * the whole app; options are those of `probaraErrorHandler`.
 */
export const probaraFastify = Object.assign(fastifyPlugin, {
  [Symbol.for('skip-override')]: true,
  [Symbol.for('fastify.display-name')]: 'probara',
});
