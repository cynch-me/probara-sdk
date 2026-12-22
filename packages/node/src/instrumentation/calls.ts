/**
 * What the instrumentation of databases, caches and queues shares: a span around a call that ends
 * with its promise, its callback or its events, and what the library returns left as it is.
 */
import { errorMonitor, type EventEmitter } from 'node:events';
import {
  RecordingSpan,
  startInactiveSpan,
  type Attributes,
  type Client,
  type SpanLink,
  type SpanTime,
} from '@probara/error-core';
import { recordingClient } from './framework.js';
import { attempt } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';

export interface CallDescription {
  name: string;
  op: string;
  attributes: Attributes;
  links?: readonly SpanLink[];
  startTime?: SpanTime;
}

/** Adds to the span of a call what its result tells. */
export type OnResult = (span: RecordingSpan, result: unknown) => void;

/**
 * The span of a call the app makes, inside the active one; nothing when no recorded span is active
 * or the call cannot be described.
 */
export function callSpan(
  client: Client,
  describe: () => CallDescription | undefined,
): RecordingSpan | undefined {
  if (recordingClient() !== client) return undefined;
  const description = attempt(describe);
  if (description === undefined) return undefined;
  const span = startInactiveSpan({ ...description, onlyIfParent: true });
  return span instanceof RecordingSpan ? span : undefined;
}

/** Runs `run` with `span` as the active one, and hands back what it returns as it is. */
export function inside<T>(client: Client, span: RecordingSpan, run: () => T): T {
  const { scopes } = client.telemetry;
  return scopes.run(scopes.forkThrough().setActiveSpan(span), run);
}

/** `callback`, run in the scope this is called in: a library calls it from that of its socket. */
export function inThisScope<T extends AnyFunction>(client: Client, callback: T): T {
  const { scope, telemetry } = client;
  return function (this: unknown, ...args: unknown[]) {
    return telemetry.scopes.run(scope, () => Reflect.apply(callback, this, args));
  } as T;
}

const NAMED_ERROR = /^\w{1,64}$/;

/** Ends the span of a call that failed; what the error says stays out, as it may quote values. */
export function failCall(span: RecordingSpan, error: unknown): void {
  const { number, code, errno, name, syscall, $metadata } = (error ?? {}) as Partial<
    Record<string, unknown>
  >;
  const httpStatus = ($metadata as { httpStatusCode?: number } | undefined)?.httpStatusCode;
  const status = [number, code, errno].find(
    (value): value is string | number =>
      typeof value === 'number' || (typeof value === 'string' && NAMED_ERROR.test(value)),
  );
  const isOfFile = span.attributes['sentry.op'] === 'file' && typeof syscall === 'string';
  const type = isOfFile ? code : name;
  span
    .setAttributes({
      'http.response.status_code': httpStatus,
      'error.type': typeof type === 'string' && type !== '' ? type : 'Error',
      'db.response.status_code':
        span.attributes['db.system.name'] === undefined || status === undefined
          ? undefined
          : String(status),
    })
    .setStatus({ code: 2, message: 'internal_error' })
    .end();
}

export function endCall(span: RecordingSpan, result?: unknown, onResult?: OnResult): void {
  if (onResult !== undefined && span.isRecording()) {
    attempt(() => {
      onResult(span, result);
    });
  }
  span.end();
}

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/** Runs `run` inside `span`, which ends when it returns or its promise settles. */
export function followPromise(
  client: Client,
  span: RecordingSpan,
  run: () => unknown,
  onResult?: OnResult,
): unknown {
  let result: unknown;
  try {
    result = inside(client, span, run);
  } catch (error) {
    failCall(span, error);
    throw error;
  }
  if (!isPromiseLike(result)) {
    endCall(span, result, onResult);
    return result;
  }
  return result.then(
    (value) => {
      endCall(span, value, onResult);
      return value;
    },
    (error: unknown) => {
      failCall(span, error);
      throw error;
    },
  );
}

/** Runs `run` inside `span`, which something else ends unless it throws. */
export function startCall(client: Client, span: RecordingSpan, run: () => unknown): unknown {
  try {
    return inside(client, span, run);
  } catch (error) {
    failCall(span, error);
    throw error;
  }
}

/** `callback(error, result)` of a call: ends `span`, then runs in the scope of the caller. */
export function followCallback(
  client: Client,
  span: RecordingSpan | undefined,
  callback: AnyFunction,
  onResult?: OnResult,
): AnyFunction {
  const own = inThisScope(client, callback);
  if (span === undefined) return own;
  return function (this: unknown, ...args) {
    if (args[0]) failCall(span, args[0]);
    else endCall(span, args[1], onResult);
    return Reflect.apply(own, this, args);
  };
}

/** Ends `span` once `emitter` says it ended or failed, without counting as a listener of its errors. */
export function followEvents(span: RecordingSpan, emitter: EventEmitter): void {
  emitter.once(errorMonitor, (error: unknown) => {
    failCall(span, error);
  });
  for (const event of ['end', 'close']) {
    emitter.once(event, () => {
      span.end();
    });
  }
}

export function isEmitter(value: unknown): value is EventEmitter {
  return typeof (value as Partial<EventEmitter> | null | undefined)?.once === 'function';
}

/** A class given as an argument, such as the one of the answer, is no callback. */
function isClass(value: object): boolean {
  return Object.getOwnPropertyDescriptor(value, 'prototype')?.writable === false;
}

/** `args` with their last callback replaced; as they are without one. */
export function withLastCallback(
  args: readonly unknown[],
  replace: (callback: AnyFunction) => AnyFunction,
): { args: unknown[]; hasCallback: boolean } {
  const index = args.findLastIndex((arg) => typeof arg === 'function' && !isClass(arg));
  if (index === -1) return { args: [...args], hasCallback: false };
  return { args: args.with(index, replace(args[index] as AnyFunction)), hasCallback: true };
}

/** Runs `original` inside `span`, which ends with its promise or its last callback. */
export function traceSpan(
  client: Client,
  span: RecordingSpan | undefined,
  original: AnyFunction,
  self: unknown,
  given: readonly unknown[],
  onResult?: OnResult,
): unknown {
  const { args, hasCallback } = withLastCallback(given, (callback) =>
    followCallback(client, span, callback, onResult),
  );
  const run = (): unknown => Reflect.apply(original, self, args);
  if (span === undefined) return run();
  return hasCallback ? startCall(client, span, run) : followPromise(client, span, run, onResult);
}

/** Records each call of `point` that ends with its promise or its last callback. */
export function traceCalls(
  client: Client,
  point: string,
  describe: (self: unknown, args: unknown[]) => CallDescription | undefined,
  onResult?: OnResult,
): () => void {
  return onCall(point, (original, self, given) => {
    const span = callSpan(client, () => describe(self, given));
    return traceSpan(client, span, original, self, given, onResult);
  });
}

export function stopAll(stops: readonly (() => void)[]): () => void {
  return () => {
    for (const stop of stops) stop();
  };
}
