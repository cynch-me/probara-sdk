import type { Client, Integration } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { attempt, instrumentation } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import { observe } from '../promises.js';
import { settled } from './agents.js';
import { partsOf } from './messages.js';
import {
  canTrace,
  inputAttributes,
  isInsideModelCall,
  settingsOf,
  traceModelCall,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
  type Usage,
} from './model-call.js';
import { replaceMethod } from './provider.js';
import { methodOf, numberOf, objectOf, stringOf, type Json } from './values.js';

const ORIGIN = 'auto.ai.pi_ai';

/** The tokens the library counted: its `input` leaves out those of the cache. */
export function usageOfPi(given: unknown): Usage {
  const { input, output, cacheRead, cacheWrite, reasoning, totalTokens } = objectOf(given);
  const counts = [input, cacheRead, cacheWrite].map((count) => numberOf(count) ?? 0);
  const read = counts.reduce((sum, count) => sum + count, 0);
  if (read === 0 && (numberOf(output) ?? 0) === 0) return {};
  return {
    input: read,
    output: numberOf(output),
    total: numberOf(totalTokens),
    cacheRead: numberOf(cacheRead),
    cacheCreation: numberOf(cacheWrite),
    reasoning: numberOf(reasoning),
  };
}

function answerOf(given: unknown): Answer {
  const message = objectOf(given);
  const reason = stringOf(message['stopReason']);
  return {
    id: stringOf(message['responseId']),
    model: stringOf(message['responseModel']) ?? stringOf(message['model']),
    finishReasons: reason === undefined ? [] : [reason],
    usage: usageOfPi(message['usage']),
    parts: [partsOf(message['content'])],
    ...(reason === 'error' ? { failed: 'Error' } : {}),
  };
}

/** A failure and an abort are answers too: the library never rejects. */
function finish(call: ModelSpan, message: unknown): void {
  const read = (): Answer => answerOf(message);
  if (objectOf(message)['stopReason'] === 'aborted') call.cancel(read);
  else call.finish(read);
}

function followEvents(call: ModelSpan, stream: object): void {
  replaceMethod(stream, 'push', (original, self, args) => {
    if (objectOf(args[0])['type'] !== 'start') call.chunk();
    return Reflect.apply(original, self, args);
  });
  const result = observe(
    methodOf(stream, 'result')?.call(stream),
    (message) => {
      finish(call, message);
    },
    (error) => {
      call.fail(error);
    },
  );
  replaceMethod(stream, 'result', () => result);
}

function describe(model: Json, context: unknown, options: unknown): ModelCall {
  return {
    operation: 'chat',
    origin: ORIGIN,
    provider: stringOf(model['provider']),
    model: stringOf(model['id']),
    attributes: settingsOf(options),
    contents() {
      const { messages, systemPrompt, tools } = objectOf(context);
      return messages === undefined ? {} : inputAttributes(messages, systemPrompt, tools);
    },
  };
}

function request(
  client: Client | undefined,
  options: GenAiOptions,
  original: AnyFunction,
  self: unknown,
  args: unknown[],
): unknown {
  const run = (): unknown => Reflect.apply(original, self, args);
  if (!canTrace(client) || isInsideModelCall()) return run();
  const [model, context, given] = args;
  const { call, result } = traceModelCall(
    client,
    describe(objectOf(model), context, given),
    options,
    run,
  );
  if (methodOf(result, 'result') === undefined) {
    return settled(call, result, (message) => {
      finish(call, message);
    });
  }
  attempt(() => {
    followEvents(call, result as object);
  });
  return result;
}

export function piAiIntegration(options: GenAiOptions = {}): Integration {
  return instrumentation('PiAi', (client) =>
    onCall('pi-ai.request', (original, self, args) =>
      request(client, options, original, self, args),
    ),
  );
}

const REQUESTS = [
  'stream',
  'streamSimple',
  'streamDeferred',
  'complete',
  'completeSimple',
  'fetchDeferred',
];

/**
 * Instruments what `createModels()` of `@earendil-works/pi-ai` made, or an object with the functions
 * of its `compat` module: for an app that bundles the library.
 */
export function instrumentPiAiClient<T extends object>(client: T, options: GenAiOptions = {}): T {
  for (const name of REQUESTS) {
    attempt(() => {
      replaceMethod(client, name, (original, self, args) =>
        request(currentClient(), options, original, self, args),
      );
    });
  }
  return client;
}
