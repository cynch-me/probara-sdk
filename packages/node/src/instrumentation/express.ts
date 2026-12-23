/** Express 4 and 5: a span for each middleware, router and route a request runs through. */
import { type Attributes, type Client, type Integration, type Pattern } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import {
  captureFrameworkError,
  isLeftOut,
  isOwnHandler,
  recordingClient,
  step,
  type FrameworkErrorOptions,
  type Step,
} from './framework.js';
import { attempt, instrumentation } from './lifecycle.js';
import { MOUNT_PATH } from './libraries.js';
import { onCall, type AnyFunction } from './load.js';
import { nameRoute } from './request.js';

export type ExpressLayerType = 'router' | 'middleware' | 'request_handler';

export interface ExpressIntegrationOptions extends FrameworkErrorOptions {
  /** Layers that get no span, by their name: the function of a middleware, the path of a route. */
  ignoreLayers?: readonly Pattern[];
  ignoreLayersType?: readonly ExpressLayerType[];
}

interface Layer {
  name?: string;
  handle: AnyFunction & { stack?: unknown };
  route?: { path?: unknown };
  method?: string;
  [MOUNT_PATH]?: unknown;
}

interface ExpressRequest {
  method?: string;
  body?: unknown;
}

type ExpressResponse = Parameters<typeof step>[3];
type Next = (error?: unknown) => void;

/** The routers a request is inside of, as their paths were written. */
const mounts = new WeakMap<object, string>();

function written(path: unknown): string {
  if (Array.isArray(path)) return path.flat(Infinity).map(written).join(',');
  return typeof path === 'string' || path instanceof RegExp ? String(path) : '';
}

function joined(mount: string, path: string): string {
  const route = `${mount}${path}`.replace(/\/{2,}/g, '/');
  return route.length > 1 ? route.replace(/\/$/, '') : route || '/';
}

function typeOf(layer: Layer): ExpressLayerType {
  if (layer.route !== undefined) return 'request_handler';
  return layer.name === 'router' || layer.name === 'mounted_app' || layer.handle.stack !== undefined
    ? 'router'
    : 'middleware';
}

const OPS = { router: 'router', middleware: 'middleware', request_handler: 'handler' } as const;

/** What `next` is given to leave a route or router, which is no error. */
function isError(value: unknown): boolean {
  return value !== undefined && value !== null && value !== 'route' && value !== 'router';
}

function runLayer(
  client: Client,
  options: ExpressIntegrationOptions,
  layer: Layer,
  request: ExpressRequest,
  response: ExpressResponse,
  next: Next,
  run: (next: Next) => unknown,
): unknown {
  const type = typeOf(layer);
  const mount = mounts.get(request) ?? '';
  const path = written(type === 'request_handler' ? layer.route?.path : layer[MOUNT_PATH]);
  const route = joined(mount, path);
  if (type === 'request_handler') {
    attempt(() => {
      nameRoute(client, request.method, route);
    });
  } else if (path !== '' && path !== '/') mounts.set(request, route);

  const leave = (error: unknown, current?: Step): void => {
    mounts.set(request, mount);
    if (isError(error)) {
      captureFrameworkError(client, 'express', error, {
        ...options,
        mechanism: 'auto.middleware.express',
        body: request.body,
      });
    }
    if (current === undefined) {
      next(error);
      return;
    }
    current.end(isError(error) ? 'failed' : undefined);
    client.telemetry.scopes.run(current.outside, () => {
      next(error);
    });
  };
  const name = type === 'middleware' ? (layer.name ?? '<anonymous>') : route;
  if (
    recordingClient() === undefined ||
    options.ignoreLayersType?.includes(type) === true ||
    isLeftOut(name, options.ignoreLayers)
  ) {
    return run(leave);
  }
  const attributes: Attributes = {
    'sentry.origin': 'auto.http.express',
    'express.name': name,
    'express.type': type,
    'http.route': type === 'middleware' && path === '/' ? undefined : route,
  };
  return step(client, { name, op: OPS[type], attributes }, request, response, (current) =>
    run((error) => {
      leave(error, current);
    }),
  );
}

/**
 * Names requests by their Express route, records a span for each layer they run through and sends
 * the errors no route caught. On by default; add it to configure it.
 */
export function expressIntegration(options: ExpressIntegrationOptions = {}): Integration {
  return instrumentation('Express', (client) =>
    onCall('express.layer', (original, self, args) => {
      const layer = self as Layer;
      const [request, response, next] = args as [ExpressRequest, ExpressResponse, Next];
      if (
        currentClient() !== client ||
        layer.method !== undefined ||
        layer.handle.length > 3 ||
        isOwnHandler(layer.handle) ||
        typeof next !== 'function'
      ) {
        return Reflect.apply(original, self, args);
      }
      return runLayer(client, options, layer, request, response, next, (wrapped) =>
        Reflect.apply(original, self, [request, response, wrapped]),
      );
    }),
  );
}
