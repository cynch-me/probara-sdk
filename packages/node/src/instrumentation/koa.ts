/** Koa 2 and 3: a span for each middleware and route handler a request runs through. */
import type { Attributes, Integration } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import {
  captureFrameworkError,
  isOwnHandler,
  onFailure,
  recordingClient,
  traceStep,
  type FrameworkErrorOptions,
} from './framework.js';
import { attempt, instrumentation } from './lifecycle.js';
import { onCall } from './load.js';
import { nameRoute } from './request.js';

export type KoaLayerType = 'middleware' | 'router';

export interface KoaIntegrationOptions extends FrameworkErrorOptions {
  /** The types of layer that get no span. */
  ignoreLayersType?: readonly KoaLayerType[];
}

interface KoaContext {
  method?: string;
  request?: { body?: unknown };
}

type Middleware = ((context: KoaContext, next: () => Promise<unknown>) => unknown) & {
  /** The router of @koa/router whose routes this middleware runs. */
  router?: { stack?: RouterLayer[] };
};

interface RouterLayer {
  path?: unknown;
  methods?: readonly string[];
  stack?: Middleware[];
}

const wrapped = new WeakSet<object>();

/** `middleware`, recorded while the SDK runs. */
function traced(middleware: Middleware, layer?: RouterLayer): Middleware {
  if (wrapped.has(middleware) || isOwnHandler(middleware)) return middleware;
  if (middleware.router !== undefined) {
    wrapped.add(middleware);
    for (const inner of middleware.router.stack ?? []) {
      inner.stack = inner.stack?.map((handler) => traced(handler, inner)) ?? [];
    }
    return middleware;
  }
  const type = layer === undefined ? 'middleware' : 'router';
  const path = layer === undefined ? undefined : String(layer.path);
  const routes = (layer?.methods?.length ?? 0) > 0;
  const name = path ?? (middleware.name === '' ? '<anonymous>' : middleware.name);
  const attributes: Attributes = {
    'sentry.origin': 'auto.http.koa',
    'koa.type': type,
    'code.function.name': middleware.name === '' ? undefined : middleware.name,
    'http.route': path,
  };
  const run: Middleware = (context, next) => {
    const client = currentClient();
    if (client !== undefined && routes) {
      attempt(() => {
        nameRoute(client, context.method, path);
      });
    }
    return recordingClient() === undefined || client === undefined || ignored.has(type)
      ? middleware(context, next)
      : traceStep(client, { name, op: type, attributes }, () => middleware(context, next));
  };
  const out = Object.assign(run, middleware);
  wrapped.add(out);
  return out;
}

let ignored: ReadonlySet<KoaLayerType> = new Set();

/**
 * Names requests by their `@koa/router` route, records a span for each middleware and sends the
 * errors none of them caught. On by default; add it to configure it.
 */
export function koaIntegration(options: KoaIntegrationOptions = {}): Integration {
  return instrumentation('Koa', (client) => {
    ignored = new Set(options.ignoreLayersType);
    const stopWrapping = onCall('koa.callback', (original, self, args) => {
      attempt(() => {
        const app = self as { middleware: Middleware[] };
        app.middleware = app.middleware.map((middleware) => traced(middleware));
      });
      return Reflect.apply(original, self, args);
    });
    const stopCatching = onCall('koa.request', (original, self, [context, run]) => {
      const request = context as KoaContext;
      return Reflect.apply(original, self, [
        context,
        (given: KoaContext) =>
          onFailure(
            () => (run as (context: KoaContext) => Promise<unknown>)(given),
            (error) => {
              if (currentClient() !== client) return;
              captureFrameworkError(client, 'koa', error, {
                ...options,
                mechanism: 'auto.middleware.koa',
                body: request.request?.body,
              });
            },
          ),
      ]);
    });
    return () => {
      stopWrapping();
      stopCatching();
    };
  });
}
