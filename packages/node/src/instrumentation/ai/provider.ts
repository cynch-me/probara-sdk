import type { Client, Integration } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { stopAll } from '../calls.js';
import { attempt, instrumentation } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import { observe } from '../promises.js';
import {
  canTrace,
  isInsideModelCall,
  traceModelCall,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
} from './model-call.js';
import { StreamWatch, followStream, type AnswerReader } from './streams.js';
import { methodOf, objectOf } from './values.js';

export interface ProviderMethod {
  describe(request: unknown, client: unknown): ModelCall;
  answer(response: unknown): Answer;
  reader(outputs: boolean): AnswerReader;
}

/** For a method that never answers with a stream. */
export const NO_STREAM = (): AnswerReader => ({ add: () => undefined, answer: () => ({}) });

function settle(call: ModelSpan, method: ProviderMethod, value: unknown): void {
  if (!call.isOpen) return;
  const watch = new StreamWatch(call, method.reader(call.recording.outputs));
  if (!followStream(value, watch)) call.finish(() => method.answer(value));
}

function followApiPromise(promise: object, call: ModelSpan, method: ProviderMethod): void {
  const parse = methodOf(promise, 'parse');
  const asResponse = methodOf(promise, 'asResponse');
  const unwrap = methodOf(promise, '_thenUnwrap');
  const sent = methodOf(promise, '_responseProps');
  const followed = new WeakMap<object, unknown>();
  let isParsed = false;
  const fail = (error: unknown): void => {
    call.fail(error);
  };
  Object.assign(promise, {
    parse() {
      isParsed = true;
      const parsed = parse?.call(promise) as object;
      const known = followed.get(parsed);
      if (known !== undefined) return known;
      const given = observe(
        parsed,
        (value) => {
          settle(call, method, value);
        },
        fail,
      );
      followed.set(parsed, given);
      return given;
    },
    asResponse() {
      return observe(
        asResponse?.call(promise),
        () => {
          if (!isParsed) call.finish();
        },
        fail,
      );
    },
    _thenUnwrap(...args: unknown[]) {
      const unwrapped = unwrap?.apply(promise, args) as object;
      followApiPromise(unwrapped, call, method);
      return unwrapped;
    },
    ...(sent === undefined
      ? {}
      : { _responseProps: () => observe(sent.call(promise), () => undefined, fail) }),
  });
}

/** A promise that parses its body once, when the app first asks for it, and never on its own. */
function followLazyPromise(promise: object, call: ModelSpan, method: ProviderMethod): void {
  const originals = promise as Record<string, unknown>;
  const then = methodOf(promise, 'then');
  let isRead = false;
  const fail = (error: unknown): void => {
    call.fail(error);
  };
  const read = (): void => {
    if (isRead) return;
    isRead = true;
    attempt(() =>
      then?.call(
        promise,
        (value: unknown) =>
          attempt(() => {
            settle(call, method, value);
          }),
        fail,
      ),
    );
  };
  for (const name of ['then', 'catch', 'finally', 'withResponse', 'map', 'asResponse']) {
    const original = originals[name];
    if (typeof original !== 'function') continue;
    const changed = (...args: unknown[]): unknown => {
      if (name !== 'asResponse') read();
      const result: unknown = Reflect.apply(original, promise, args);
      if (name !== 'asResponse') return result;
      return observe(
        result,
        () => {
          if (!isRead) call.finish();
        },
        fail,
      );
    };
    Object.defineProperty(promise, name, { configurable: true, writable: true, value: changed });
  }
}

/** Follows what a method returned; what to give the app. */
function followResult(result: unknown, call: ModelSpan, method: ProviderMethod): unknown {
  if (!call.isOpen) return result;
  if (methodOf(result, '_thenUnwrap') !== undefined) {
    followApiPromise(result as object, call, method);
  } else if (methodOf(result, 'asResponse') !== undefined) {
    followLazyPromise(result as object, call, method);
  } else if (methodOf(result, 'then') !== undefined) {
    return observe(
      result,
      (value) => {
        settle(call, method, value);
      },
      (error) => {
        call.fail(error);
      },
    );
  } else settle(call, method, result);
  return result;
}

export function callProvider(
  client: Client | undefined,
  options: GenAiOptions,
  method: ProviderMethod,
  original: AnyFunction,
  self: unknown,
  args: unknown[],
): unknown {
  const run = (): unknown => Reflect.apply(original, self, args);
  if (!canTrace(client) || isInsideModelCall()) return run();
  const described = attempt(() => method.describe(args[0], self));
  if (described === undefined) return run();
  const { call, result } = traceModelCall(client, described, options, run);
  return attempt(() => followResult(result, call, method)) ?? result;
}

export function providerIntegration(
  name: string,
  methods: Readonly<Record<string, ProviderMethod>>,
  options: GenAiOptions,
): Integration {
  return instrumentation(name, (client) =>
    stopAll(
      Object.entries(methods).map(([point, method]) =>
        onCall(point, (original, self, args) =>
          callProvider(client, options, method, original, self, args),
        ),
      ),
    ),
  );
}

const instrumented = new WeakSet<object>();

export function replaceMethod(holder: unknown, name: string, change: MethodChange): void {
  const original = methodOf(holder, name);
  if (original === undefined || instrumented.has(original)) return;
  const changed = function (this: unknown, ...args: unknown[]): unknown {
    return change(original, this, args);
  };
  instrumented.add(changed);
  Object.defineProperty(holder, name, { configurable: true, writable: true, value: changed });
}

function propertyOf(api: object, name: string): PropertyDescriptor | undefined {
  let holder: object | null = api;
  while (holder !== null) {
    const property = Object.getOwnPropertyDescriptor(holder, name);
    if (property !== undefined) return property;
    holder = Object.getPrototypeOf(holder) as object | null;
  }
  return undefined;
}

/** Runs `change` with `api[name]`, once the app asks for it when reading it creates it. */
function whenRead(api: object, name: string, change: (value: unknown) => void): void {
  const property: {
    get?: (this: unknown) => unknown;
    set?: (this: unknown, value: never) => void;
  } = propertyOf(api, name) ?? {};
  const { get, set } = property;
  if (get === undefined) {
    change(objectOf(api)[name]);
    return;
  }
  Object.defineProperty(api, name, {
    configurable: true,
    ...(set === undefined ? {} : { set }),
    get() {
      const value: unknown = Reflect.apply(get, api, []);
      attempt(() => {
        change(value);
      });
      return value;
    },
  });
}

export type MethodChange = (original: AnyFunction, self: unknown, args: unknown[]) => unknown;

/** Changes the methods of `api` at each path, and those of the copies `withOptions` makes. */
export function changeMethods<T extends object>(
  api: T,
  changes: Readonly<Record<string, MethodChange>>,
): T {
  for (const [path, changeCall] of Object.entries(changes)) {
    const [first = '', ...others] = path.split('.');
    const name = others.pop();
    const change = (holder: unknown, own: string): void => {
      replaceMethod(holder, own, changeCall);
    };
    attempt(() => {
      if (name === undefined) change(api, first);
      else {
        whenRead(api, first, (value) => {
          change(
            others.reduce<unknown>((found, key) => objectOf(found)[key], value),
            name,
          );
        });
      }
    });
  }
  attempt(() => {
    replaceMethod(api, 'withOptions', (original, self, args) => {
      const made = Reflect.apply(original, self, args);
      return typeof made === 'object' && made !== null ? changeMethods(made, changes) : made;
    });
  });
  return api;
}

/** Records the calls of the methods of `api` at each path, as the integration of its provider does. */
export function providerChanges(
  methods: Readonly<Record<string, ProviderMethod>>,
  options: GenAiOptions,
): Record<string, MethodChange> {
  return Object.fromEntries(
    Object.entries(methods).map(([path, method]) => [
      path,
      (original, self, args) =>
        callProvider(currentClient(), options, method, original, self, args),
    ]),
  );
}

export function instrumentMethods<T extends object>(
  api: T,
  methods: Readonly<Record<string, ProviderMethod>>,
  options: GenAiOptions,
): T {
  return changeMethods(api, providerChanges(methods, options));
}
