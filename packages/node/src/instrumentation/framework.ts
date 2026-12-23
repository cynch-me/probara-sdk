/** What the instrumentation of the web frameworks shares: spans around their steps, and errors. */
import {
  RecordingSpan,
  getActiveSpan,
  startSpanManual,
  startSpan,
  type Attributes,
  type Client,
  type Pattern,
  type Scope,
} from '@probara/error-core';
import { automaticBodySize, currentClient } from '../sdk.js';
import { attempt } from './lifecycle.js';
import { isServerError, setRequestData, stateOf } from './request.js';

export interface FrameworkErrorOptions {
  /**
   * Whether an error is sent: errors without a status or with a 5xx status unless given; `false`
   * sends none by itself.
   */
  shouldHandleError?: false | ((error: unknown) => boolean);
}

/** The frameworks whose errors the middleware of this package sends, as the app asked it to. */
const handledByMiddleware = new Set<string>();

/** The app reports the errors of `framework` with the middleware: nothing else does. */
export function reportedByMiddleware(framework: string): void {
  handledByMiddleware.add(framework);
}

export function forgetMiddleware(): void {
  handledByMiddleware.clear();
}

const ownHandlers = new WeakSet<object>();

/** Marks a middleware of this package, which gets no span. */
export function ownHandler<T extends object>(handler: T): T {
  ownHandlers.add(handler);
  return handler;
}

export function isOwnHandler(handler: object): boolean {
  return ownHandlers.has(handler);
}

/** Sends an error a framework caught, unless the options or the middleware of the app say no. */
export function captureFrameworkError(
  client: Client,
  framework: string,
  error: unknown,
  options: FrameworkErrorOptions & {
    mechanism: string;
    body?: unknown;
    contexts?: Record<string, Record<string, unknown>>;
  },
): void {
  if (handledByMiddleware.has(framework) || options.shouldHandleError === false) return;
  const shouldHandle = options.shouldHandleError ?? isServerError;
  attempt(() => {
    if (!shouldHandle(error)) return;
    client.telemetry.scopes.run(scopeOf(error) ?? client.scope, () => {
      client.withScope((scope) => {
        setRequestData(scope, options.body, automaticBodySize());
        for (const [name, context] of Object.entries(options.contexts ?? {})) {
          scope.setContext(name, context);
        }
        client.captureException(error, { mechanism: { type: options.mechanism, handled: false } });
      });
    });
  });
}

/** The scope each error was thrown in: the span that failed, wherever the error is caught. */
const thrownIn = new WeakMap<object, Scope>();

function scopeOf(error: unknown): Scope | undefined {
  return typeof error === 'object' && error !== null ? thrownIn.get(error) : undefined;
}

function isPromise(value: unknown): value is Promise<unknown> {
  return value instanceof Promise;
}

/** Runs `run`, calling `failed` with what it throws or rejects with before that goes on. */
export function onFailure<T>(run: () => T, failed: (error: unknown) => unknown): T {
  let result: T;
  try {
    result = run();
  } catch (error) {
    failed(error);
    throw error;
  }
  if (!isPromise(result)) return result;
  return result.catch(async (error: unknown) => {
    await failed(error);
    throw error;
  }) as T;
}

/**
 * Runs `run` in a span of its own inside the active one, which ends when `run` returns or its
 * promise settles.
 */
export function traceStep<T>(
  client: Client,
  description: { name: string; op: string; attributes: Attributes },
  run: () => T,
): T {
  return startSpan(description, () =>
    onFailure(run, (error) => {
      if (typeof error === 'object' && error !== null && !thrownIn.has(error)) {
        thrownIn.set(error, client.scope);
      }
    }),
  );
}

/** The client while what runs is recorded; nothing outside a recorded span. */
export function recordingClient(): Client | undefined {
  const client = currentClient();
  return client !== undefined && getActiveSpan() instanceof RecordingSpan ? client : undefined;
}

export interface Step {
  span: RecordingSpan;
  /** The scope outside the step, for what follows it. */
  outside: Scope;
  end(status?: 'failed' | 'cancelled'): void;
}

interface Answering {
  once(event: 'finish' | 'close', listener: () => void): unknown;
  off(event: 'finish' | 'close', listener: () => void): unknown;
  writableFinished?: boolean;
}

/**
 * Runs `run` in a span of its own inside the active one, which ends when `run` says or when the
 * response does.
 */
export function step<T>(
  client: Client,
  description: { name: string; op: string; attributes: Attributes },
  request: object,
  response: Answering | undefined,
  run: (step: Step) => T,
): T {
  const outside = client.scope;
  return startSpanManual(description, (span) => {
    const closing = stateOf(request)?.closing;
    const finish = (): void => {
      end(response?.writableFinished === false ? 'cancelled' : undefined);
    };
    const end = (status?: 'failed' | 'cancelled'): void => {
      closing?.delete(finish);
      if (closing === undefined) response?.off('close', finish);
      if (!span.isRecording()) return;
      if (status !== undefined) {
        span.setStatus({ code: 2, message: status === 'failed' ? 'internal_error' : status });
      }
      span.end();
    };
    if (closing === undefined) response?.once('close', finish);
    else closing.add(finish);
    return run({ span: span as RecordingSpan, outside, end });
  });
}

/** Whether `name` is one the options leave out: the whole of it, or what a pattern matches. */
export function isLeftOut(name: string, rules: readonly Pattern[] = []): boolean {
  return rules.some((rule) => (typeof rule === 'string' ? rule === name : rule.test(name)));
}
