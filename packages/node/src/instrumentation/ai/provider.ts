import type { Client, Integration } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { stopAll } from '../calls.js';
import { attempt, instrumentation } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import {
  canTrace,
  isInsideModelCall,
  observe,
  traceModelCall,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
} from './model-call.js';
import { StreamWatch, followStream, type AnswerReader } from './streams.js';
import { methodOf, objectOf } from './values.js';

export interface ProviderMethod {
  describe(request: unknown): ModelCall;
  answer(response: unknown): Answer;
  reader(outputs: boolean): AnswerReader;
}

function settle(call: ModelSpan, method: ProviderMethod, value: unknown): void {
  if (!call.isOpen) return;
  const watch = new StreamWatch(call, method.reader(call.recording.outputs));
  if (!followStream(value, watch)) call.finish(() => method.answer(value));
}

function followApiPromise(promise: object, call: ModelSpan, method: ProviderMethod): void {
  const parse = methodOf(promise, 'parse');
  const asResponse = methodOf(promise, 'asResponse');
  const unwrap = methodOf(promise, '_thenUnwrap');
  const seen = new WeakSet<object>();
  let isParsed = false;
  const fail = (error: unknown): void => {
    call.fail(error);
  };
  Object.assign(promise, {
    parse() {
      isParsed = true;
      const parsed = parse?.call(promise) as object;
      if (seen.has(parsed)) return parsed;
      seen.add(parsed);
      return observe(
        parsed,
        (value) => {
          settle(call, method, value);
        },
        fail,
      );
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
  });
}

function followResult(result: unknown, call: ModelSpan, method: ProviderMethod): void {
  if (!call.isOpen) return;
  if (methodOf(result, '_thenUnwrap') !== undefined) {
    followApiPromise(result as object, call, method);
  } else if (methodOf(result, 'then') !== undefined) {
    observe(
      result,
      (value) => {
        settle(call, method, value);
      },
      (error) => {
        call.fail(error);
      },
    );
  } else settle(call, method, result);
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
  const described = attempt(() => method.describe(args[0]));
  if (described === undefined) return run();
  const { call, result } = traceModelCall(client, described, options, run);
  attempt(() => {
    followResult(result, call, method);
  });
  return result;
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

export function replaceMethod(
  holder: unknown,
  name: string,
  change: (original: AnyFunction, self: unknown, args: unknown[]) => unknown,
): void {
  const original = methodOf(holder, name);
  if (original === undefined || instrumented.has(original)) return;
  const changed = function (this: unknown, ...args: unknown[]): unknown {
    return change(original, this, args);
  };
  instrumented.add(changed);
  Object.defineProperty(holder, name, { configurable: true, writable: true, value: changed });
}

export function instrumentMethods<T extends object>(
  api: T,
  methods: Readonly<Record<string, ProviderMethod>>,
  options: GenAiOptions,
): T {
  for (const [path, method] of Object.entries(methods)) {
    const names = path.split('.');
    const name = names.pop() ?? '';
    const holder = attempt(() => names.reduce<unknown>((found, key) => objectOf(found)[key], api));
    replaceMethod(holder, name, (original, self, args) =>
      callProvider(currentClient(), options, method, original, self, args),
    );
  }
  return api;
}
