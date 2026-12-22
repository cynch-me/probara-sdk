/** tRPC: a middleware that records each procedure and sends the errors it fails with. */
import { startSpan, type Attributes, type Client } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import { captureFrameworkError, onFailure, type FrameworkErrorOptions } from './framework.js';
import { known } from './lifecycle.js';

export interface TrpcMiddlewareOptions extends FrameworkErrorOptions {
  /**
   * Sends the input of the procedure with its errors: only with
   * `dataCollection.httpBodies: ['incomingRequest']` or `sendDefaultPii` unless given.
   */
  attachRpcInput?: boolean;
  /** Records each procedure as a segment of its own, also inside a request. */
  forceTransaction?: boolean;
}

/** What tRPC 10 and 11 give a middleware. */
interface ProcedureCall<T> {
  path?: unknown;
  type?: unknown;
  /** The input as tRPC 10 gives it. */
  rawInput?: unknown;
  /** Reads the input, since tRPC 11. */
  getRawInput?: () => Promise<unknown>;
  next: () => Promise<T>;
}

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** The error of a result: tRPC answers with it instead of throwing. */
function errorOf(result: unknown): unknown {
  if (typeof result !== 'object' || result === null) return undefined;
  const { ok, error } = result as { ok?: unknown; error?: unknown };
  return ok === false ? error : undefined;
}

async function inputOf<T>({ rawInput, getRawInput }: ProcedureCall<T>): Promise<unknown> {
  if (rawInput !== undefined) return rawInput;
  try {
    return await getRawInput?.();
  } catch {
    return undefined;
  }
}

function sendsInput(client: Client, { attachRpcInput }: TrpcMiddlewareOptions): boolean {
  return attachRpcInput ?? client.telemetry.dataCollection.httpBodies.includes('incomingRequest');
}

/**
 * Records each procedure it is used in and sends the errors of its resolver:
 *
 * ```ts
 * const t = initTRPC.create();
 * const procedure = t.procedure.use(Probara.trpcMiddleware());
 * ```
 *
 * Each call runs in a scope of its own, so what a procedure of a batch sets stays in it.
 */
export function trpcMiddleware(options: TrpcMiddlewareOptions = {}) {
  return async function probaraTrpcMiddleware<T>(call: ProcedureCall<T>): Promise<T> {
    const client = currentClient();
    if (client === undefined) return call.next();
    const path = textOf(call.path);
    const type = textOf(call.type);
    const input = sendsInput(client, options) ? await inputOf(call) : undefined;
    return client.withIsolationScope(async (own) => {
      own.setContext('trpc', known({ procedure_path: path, procedure_type: type, input }));
      const attributes: Attributes = {
        'sentry.origin': 'auto.rpc.trpc',
        'sentry.segment.name.source': 'route',
        'rpc.system.name': 'trpc',
        'rpc.method': path,
        'trpc.procedure_path': path,
        'trpc.procedure_type': type,
      };
      const capture = (error: unknown): void => {
        captureFrameworkError(client, 'trpc', error, {
          shouldHandleError: options.shouldHandleError ?? (() => true),
          mechanism: 'auto.rpc.trpc.middleware',
        });
      };
      return startSpan(
        {
          name: `trpc/${path ?? 'procedure'}`,
          op: 'rpc',
          attributes,
          ...(options.forceTransaction === undefined
            ? {}
            : { forceTransaction: options.forceTransaction }),
        },
        async (span) => {
          const result = await onFailure(() => call.next(), capture);
          const error = errorOf(result);
          if (error !== undefined) {
            span.setStatus({ code: 2, message: 'internal_error' });
            capture(error);
          }
          return result;
        },
      );
    });
  };
}
