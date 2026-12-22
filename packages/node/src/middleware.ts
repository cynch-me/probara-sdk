/**
 * Request middleware for Express, Hono and Fastify: each request runs in a scope of its own,
 * carrying the request (scrubbed), the trace (`sentry-trace`, `baggage`) and the replay id of the browser that made it, and the errors it
 * throws are sent unless their status is below 500. The response names the first event sent.
 */
import { AsyncResource } from 'node:async_hooks';
import {
  REPLAY_EVENT_HEADER as REPLAY_EVENT_HEADER_NAME,
  REPLAY_ID_HEADER,
  TEST_CONTEXT_HEADER,
  type Client,
  type Scope,
} from '@probara/error-core';
import { ownHandler, reportedByMiddleware } from './instrumentation/framework.js';
import { honoBody } from './instrumentation/hono.js';
import {
  insideRequest,
  isServerError,
  nameRoute,
  routeName,
  setRequestData,
  setTestContext,
  setTrace,
  stateOf,
  traceOf,
  trackRequest,
} from './instrumentation/request.js';
import { requestInfo } from './privacy.js';
import {
  EXPOSE_HEADERS,
  answerHeaders,
  answerResponse,
  exposedHeaders,
  linkReplay,
} from './replay-link.js';
import { currentClient, requestSessions } from './sdk.js';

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

/**
 * Runs `callback` in the scope of a request: the one `httpIntegration` gave it, or else one of its
 * own in the trace `isolate` sets, counted as a session by `isolate` too.
 */
function inRequest<T>(
  client: Client,
  request: unknown,
  isolate: (scope: Scope) => void,
  callback: (scope: Scope) => T,
): T {
  const state = stateOf(request);
  if (state !== undefined) return insideRequest(state, () => callback(state.scope));
  return client.withIsolationScope((scope) => {
    try {
      isolate(scope);
    } catch {
      // A request that cannot be read still runs.
    }
    return callback(scope);
  });
}

/** Sets the request of the next events of the current request. */
function describeRequest(client: Client, request: ReturnType<typeof requestInfo>): void {
  client.updateScope((scope) => {
    scope.setRequest(request);
  });
}

/** The first Express middleware: runs the rest of the request in a scope of its own. */
export function probaraRequestHandler(): (
  request: ExpressRequestLike,
  response: unknown,
  next: ExpressNext,
) => void {
  return ownHandler((request, response, next) => {
    const client = currentClient();
    if (client === undefined) {
      next();
      return;
    }
    const isolate = (scope: Scope): void => {
      trackRequest(scope, response);
      setTestContext(scope, request.headers[TEST_CONTEXT_HEADER]);
      setTrace(client, scope, traceOf(request.headers));
      linkReplay(scope, request.headers[REPLAY_ID_HEADER], (eventId) => {
        answerResponse(response, eventId);
      });
    };
    inRequest(client, request, isolate, () => {
      try {
        describeRequest(
          client,
          requestInfo(
            request.method ?? 'GET',
            expressUrl(request),
            request.headers,
            client.telemetry.dataCollection,
          ),
        );
      } catch {
        // A request that cannot be read still runs.
      }
      next();
    });
  });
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
  reportedByMiddleware('express');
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
  /** What the server hands the app: the Node request, with `@hono/node-server`. */
  env?: unknown;
}

function answerHono(context: HonoContextLike, eventId: string): void {
  try {
    answerHeaders(context.res.headers, eventId);
  } catch {
    context.res = new Response(context.res.body, context.res);
    answerHeaders(context.res.headers, eventId);
  }
}

function matchedRoute(context: HonoContextLike): string | undefined {
  const routes = context.req.matchedRoutes ?? [];
  return [...routes].reverse().find((candidate) => candidate.method !== 'ALL')?.path;
}

function honoRoute(context: HonoContextLike): string | undefined {
  return routeName(context.req.raw.method, matchedRoute(context));
}

function nameHono(client: Client, context: HonoContextLike): void {
  try {
    const route = matchedRoute(context);
    if (route !== undefined) nameRoute(client, context.req.raw.method, route);
  } catch {
    // A request that cannot be named keeps its name.
  }
}

/** The Hono middleware: `app.use(probaraHono())` first; `app.onError` still answers. */
export function probaraHono(
  options: ErrorHandlerOptions = {},
): (context: HonoContextLike, next: () => Promise<void>) => Promise<void> {
  const shouldHandle = options.shouldHandleError ?? isServerError;
  reportedByMiddleware('hono');
  return ownHandler(async (context, next) => {
    const client = currentClient();
    if (client === undefined) {
      await next();
      return;
    }
    const { headers } = context.req.raw;
    const incoming = (context.env as { incoming?: unknown } | undefined)?.incoming;
    const isolated = stateOf(incoming) !== undefined;
    const isolate = (scope: Scope): void => {
      requestSessions()?.start(scope);
      setTestContext(scope, headers.get(TEST_CONTEXT_HEADER));
      setTrace(client, scope, {
        sentryTrace: headers.get('sentry-trace'),
        baggage: headers.get('baggage'),
        traceparent: headers.get('traceparent'),
      });
    };
    await inRequest(client, incoming, isolate, async (scope) => {
      let linkedEvent: string | undefined;
      try {
        try {
          const { method, url } = context.req.raw;
          describeRequest(
            client,
            requestInfo(method, url, headers, client.telemetry.dataCollection),
          );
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
        nameHono(client, context);
        if (!isolated) requestSessions()?.end(scope);
      }
    });
  });
}

interface FastifyRequestLike {
  method: string;
  url: string;
  protocol?: string;
  headers: Record<string, string | string[] | undefined>;
  /** The Node request. */
  readonly raw?: unknown;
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
  reportedByMiddleware('fastify');
  instance.addHook('onRequest', (request, reply, next) => {
    const client = currentClient();
    if (client === undefined) {
      next();
      return;
    }
    const isolate = (scope: Scope): void => {
      trackRequest(scope, reply.raw);
      setTestContext(scope, request.headers[TEST_CONTEXT_HEADER]);
      setTrace(client, scope, traceOf(request.headers));
    };
    inRequest(client, request.raw, isolate, (scope) => {
      fastifyRequests.set(request, { resource: new AsyncResource('probara.request') });
      try {
        describeRequest(
          client,
          requestInfo(
            request.method,
            fastifyUrl(request),
            request.headers,
            client.telemetry.dataCollection,
          ),
        );
        nameRoute(client, request.method, request.routeOptions?.url);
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
          client.updateScope((scope) => {
            setRequestData(scope, request.body);
          });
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
