/** Hapi 21: a span for each request extension and route handler. */
import type { IncomingMessage } from 'node:http';
import type { Attributes, Client, Integration } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import {
  captureFrameworkError,
  recordingClient,
  traceStep,
  type FrameworkErrorOptions,
} from './framework.js';
import { attempt, instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';
import { insideRequest, nameRoute, stateOf } from './request.js';

export type HapiIntegrationOptions = FrameworkErrorOptions;

interface HapiRequest {
  method: string;
  route: { path: string };
  _route?: { _special?: boolean };
  raw: { req: IncomingMessage };
  payload?: unknown;
}

interface HapiServer {
  realm?: { plugin?: string };
}

type RouteConfig = Record<string, unknown>;

const REQUEST_EXTENSIONS = new Set([
  'onRequest',
  'onPreAuth',
  'onCredentials',
  'onPostAuth',
  'onPreHandler',
  'onPostHandler',
  'onPreResponse',
]);

const wrapped = new WeakSet<object>();

/** `method`, recorded while the SDK runs. */
function traced(
  client: Client,
  description: { name: string; op: string; attributes: Attributes },
  method: unknown,
): unknown {
  if (typeof method !== 'function' || wrapped.has(method)) return method;
  const run = method as AnyFunction;
  const out = function (this: unknown, ...args: unknown[]): unknown {
    return recordingClient() === client
      ? traceStep(client, description, () => Reflect.apply(run, this, args))
      : Reflect.apply(run, this, args);
  };
  wrapped.add(out);
  return out;
}

function tracedRoute(client: Client, server: HapiServer, given: unknown): unknown {
  if (typeof given !== 'object' || given === null) return given;
  const route = given as RouteConfig;
  const path = String(route['path']);
  const plugin = server.realm?.plugin;
  const trace = (handler: unknown): unknown =>
    traced(
      client,
      {
        name: path,
        op: plugin === undefined ? 'router' : 'handler',
        attributes: {
          'sentry.origin': 'auto.http.hapi',
          'hapi.type': plugin === undefined ? 'router' : 'plugin',
          'hapi.plugin.name': plugin,
          'http.route': path,
        },
      },
      handler,
    );
  const out: RouteConfig = { ...route };
  if ('handler' in out) out['handler'] = trace(out['handler']);
  for (const key of ['options', 'config']) {
    const options = out[key];
    if (typeof options !== 'object' || options === null || !('handler' in options)) continue;
    out[key] = { ...options, handler: trace(options.handler) };
  }
  return out;
}

function tracedExtension(client: Client, type: unknown, method: unknown): unknown {
  if (typeof type !== 'string' || !REQUEST_EXTENSIONS.has(type)) return method;
  if (Array.isArray(method)) return method.map((one) => tracedExtension(client, type, one));
  const named = typeof method === 'function' && !['', 'method'].includes(method.name);
  return traced(
    client,
    {
      name: `ext - ${type}${named ? ` - ${method.name}` : ''}`,
      op: 'middleware',
      attributes: {
        'sentry.origin': 'auto.http.hapi',
        'hapi.type': 'server.ext',
        'server.ext.type': type,
      },
    },
    method,
  );
}

function tracedExtensions(client: Client, args: unknown[]): unknown[] {
  const [events, method, options] = args;
  if (typeof events === 'string') {
    return method === undefined ? args : [events, tracedExtension(client, events, method), options];
  }
  const one = (event: unknown): unknown => {
    if (typeof event !== 'object' || event === null) return event;
    const { type, method: run } = event as { type?: unknown; method?: unknown };
    return { ...event, method: tracedExtension(client, type, run) };
  };
  return [Array.isArray(events) ? events.map(one) : one(events), ...args.slice(1)];
}

/**
 * Names requests by their Hapi route, records a span for each extension and handler and sends the
 * errors they throw. On by default; add it to configure it.
 */
export function hapiIntegration(options: HapiIntegrationOptions = {}): Integration {
  return instrumentation('Hapi', (client) => {
    const stops = [
      onCall('hapi.route', (original, self, args) => {
        const given = attempt(() => {
          const [routes, ...rest] = args;
          const trace = (route: unknown): unknown => tracedRoute(client, self as HapiServer, route);
          return [Array.isArray(routes) ? routes.map(trace) : trace(routes), ...rest];
        });
        return Reflect.apply(original, self, given ?? args);
      }),
      onCall('hapi.ext', (original, self, args) =>
        Reflect.apply(original, self, attempt(() => tracedExtensions(client, args)) ?? args),
      ),
      onCall('hapi.execute', (original, self, args) => {
        attempt(() => {
          const request = args[0] as HapiRequest;
          if (currentClient() !== client || request._route?._special === true) return;
          nameRoute(client, request.method, request.route.path);
        });
        return Reflect.apply(original, self, args);
      }),
      onCall('hapi.error', (_original, _self, args) => {
        const [request, event] = args as [HapiRequest, { error?: unknown } | undefined];
        if (currentClient() !== client || event?.error === undefined) return undefined;
        const capture = (): void => {
          captureFrameworkError(client, 'hapi', event.error, {
            ...options,
            mechanism: 'auto.function.hapi',
            body: request.payload,
          });
        };
        const state = stateOf(request.raw.req);
        if (state === undefined) capture();
        else insideRequest(state, capture);
        return undefined;
      }),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  });
}
