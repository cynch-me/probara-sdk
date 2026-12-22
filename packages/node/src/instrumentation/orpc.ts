/** oRPC 1: a span for each procedure called. */
import { type Attributes, type Integration } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import {
  captureFrameworkError,
  onFailure,
  recordingClient,
  traceStep,
  type FrameworkErrorOptions,
} from './framework.js';
import { attempt, instrumentation, serverSpan } from './lifecycle.js';
import { onCall } from './load.js';
import { nameRoute } from './request.js';

/** An error of the client gets no event: an `ORPCError` whose code is not of a server error. */
export type OrpcIntegrationOptions = FrameworkErrorOptions;

const SERVER_CODES = new Set([
  'INTERNAL_SERVER_ERROR',
  'NOT_IMPLEMENTED',
  'BAD_GATEWAY',
  'SERVICE_UNAVAILABLE',
  'GATEWAY_TIMEOUT',
]);

function isServerFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return true;
  const { name, code } = error as { name?: unknown; code?: unknown };
  if (name === 'AbortError') return false;
  const isOrpcError = 'defined' in error && 'status' in error && typeof code === 'string';
  return !isOrpcError || SERVER_CODES.has(code);
}

/** The requests already named: the first procedure of a batch names it. */
const named = new WeakSet<object>();

/**
 * Names requests by the oRPC procedure they call, records it and sends the errors it throws. On by
 * default; add it to configure it. oRPC is an ES module: start Node with
 * `--import @probara/node/register`.
 */
export function orpcIntegration(options: OrpcIntegrationOptions = {}): Integration {
  return instrumentation('ORPC', (client) =>
    onCall('orpc.procedure', (original, self, args) => {
      if (currentClient() !== client) return Reflect.apply(original, self, args);
      const { path } = (args[1] ?? {}) as { path?: readonly string[] };
      const procedure = Array.isArray(path) && path.length > 0 ? path.join('/') : undefined;
      attempt(() => {
        const root = serverSpan();
        if (procedure === undefined || (root !== undefined && named.has(root))) return;
        if (root !== undefined) named.add(root);
        nameRoute(client, client.isolationScope.getRequest()?.method, procedure);
      });
      const run = (): unknown =>
        onFailure(
          () => Reflect.apply(original, self, args),
          (error) => {
            captureFrameworkError(client, 'orpc', error, {
              shouldHandleError: options.shouldHandleError ?? isServerFailure,
              mechanism: 'auto.rpc.orpc',
              contexts: { orpc: { procedure_path: procedure } },
            });
          },
        );
      const attributes: Attributes = {
        'sentry.origin': 'auto.rpc.orpc',
        'rpc.system.name': 'orpc',
        'rpc.method': procedure,
      };
      return recordingClient() === undefined
        ? run()
        : traceStep(client, { name: procedure ?? 'orpc procedure', op: 'rpc', attributes }, run);
    }),
  );
}
