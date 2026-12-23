/** Hono on Node: a span for each middleware and handler a request runs through. */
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
import type { HonoHandler } from './libraries.js';
import { onCall, type AnyFunction } from './load.js';
import { nameRoute } from './request.js';

export type HonoIntegrationOptions = FrameworkErrorOptions;

export interface HonoBodyCache {
  req: { bodyCache?: Partial<Record<'json' | 'text', unknown>> };
}

interface HonoContext extends HonoBodyCache {
  req: HonoBodyCache['req'] & { method: string; raw: Request };
}

/** The body the handler read, from Hono's cache: the request stream is never read again. */
export async function honoBody(context: HonoBodyCache): Promise<unknown> {
  const cache = context.req.bodyCache;
  if (cache === undefined) return undefined;
  try {
    return await (cache.json ?? cache.text);
  } catch {
    return undefined;
  }
}

/** The handler as written: Hono wraps those of an app mounted with its own `onError`. */
function writtenHandler(handler: AnyFunction): AnyFunction {
  const inner = (handler as { __COMPOSED_HANDLER?: unknown }).__COMPOSED_HANDLER;
  return typeof inner === 'function' ? (inner as AnyFunction) : handler;
}

/**
 * Names requests by their Hono route, records a span for each middleware and handler and sends the
 * errors they throw. On by default; add it to configure it. Hono is an ES module: start Node with
 * `--import @probara/node/register`.
 */
export function honoIntegration(options: HonoIntegrationOptions = {}): Integration {
  return instrumentation('Hono', (client) =>
    onCall('hono.handler', (original, self, args) => {
      const { method, path, handler } = self as HonoHandler;
      const [context, next] = args as [HonoContext, () => Promise<unknown>];
      const written = writtenHandler(handler);
      if (currentClient() !== client || isOwnHandler(written)) return original(...args);
      const isMiddleware = written.length > 1;
      if (method !== 'ALL' || !isMiddleware) {
        attempt(() => {
          nameRoute(client, context.req.method, path);
        });
      }
      const run = (then: () => Promise<unknown>): unknown =>
        onFailure(
          () => original(context, then),
          async (error) => {
            const body = context.req.bodyCache === undefined ? undefined : await honoBody(context);
            captureFrameworkError(client, 'hono', error, {
              ...options,
              mechanism: 'auto.http.hono.context_error',
              body,
            });
          },
        );
      if (recordingClient() === undefined) return run(next);
      const name = isMiddleware ? written.name || '<anonymous>' : path;
      const attributes: Attributes = {
        'sentry.origin': isMiddleware ? 'auto.middleware.hono' : 'auto.http.hono',
        'hono.type': isMiddleware ? 'middleware' : 'request_handler',
        'hono.name': name,
        'http.route': isMiddleware ? undefined : path,
      };
      if (!isMiddleware)
        return traceStep(client, { name, op: 'handler', attributes }, () => run(next));
      const outside = client.scope;
      return traceStep(client, { name, op: 'middleware', attributes }, () =>
        run(() => client.telemetry.scopes.run(outside, next)),
      );
    }),
  );
}
