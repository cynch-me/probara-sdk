import type { Integration } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { stopAll } from '../calls.js';
import { instrumentation } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import { followRunner, followRunners, followSessionRunner } from './anthropic-tools.js';
import {
  inputAttributes,
  settingsOf,
  type Answer,
  type GenAiOptions,
  type Usage,
} from './model-call.js';
import { partsOf, textPart } from './messages.js';
import { StreamedOutput } from './output.js';
import {
  callProvider,
  changeMethods,
  providerChanges,
  providerIntegration,
  replaceMethod,
  type MethodChange,
  type ProviderMethod,
} from './provider.js';
import type { AnswerReader } from './streams.js';
import { numberOf, objectOf, stringOf, type Json } from './values.js';

function usageOf(given: Json): Usage {
  const fresh = numberOf(given['input_tokens']);
  const cacheRead = numberOf(given['cache_read_input_tokens']);
  const cacheCreation = numberOf(given['cache_creation_input_tokens']);
  return {
    input: fresh === undefined ? undefined : fresh + (cacheRead ?? 0) + (cacheCreation ?? 0),
    output: numberOf(given['output_tokens']),
    cacheRead,
    cacheCreation,
  };
}

export function answerOf(given: unknown): Answer {
  const message = objectOf(given);
  const reason = stringOf(message['stop_reason']);
  return {
    id: stringOf(message['id']),
    model: stringOf(message['model']),
    finishReasons: reason === undefined ? [] : [reason],
    usage: usageOf(objectOf(message['usage'])),
    parts: [partsOf(message['content'])],
  };
}

export function readMessage(outputs: boolean): AnswerReader {
  const output = new StreamedOutput(outputs);
  let message: Json = {};
  let usage: Json = {};
  let reason: string | undefined;
  const count = (given: unknown): void => {
    const counted = Object.entries(objectOf(given)).filter(([, value]) => value !== null);
    usage = { ...usage, ...Object.fromEntries(counted) };
  };
  return {
    add(given) {
      const event = objectOf(given);
      const delta = objectOf(event['delta']);
      switch (event['type']) {
        case 'message_start':
          message = objectOf(event['message']);
          count(message['usage']);
          break;
        case 'content_block_start': {
          const block = objectOf(event['content_block']);
          if (block['type'] === 'text') output.text(0, block['text']);
          else if (block['name'] !== undefined) output.tool(event['index'], block, '');
          break;
        }
        case 'content_block_delta':
          if (delta['type'] === 'text_delta') output.text(0, delta['text']);
          if (delta['type'] === 'input_json_delta') {
            output.tool(event['index'], {}, delta['partial_json']);
          }
          break;
        case 'message_delta':
          reason = stringOf(delta['stop_reason']) ?? reason;
          count(event['usage']);
          break;
      }
    },
    answer: () => ({
      ...answerOf({ ...message, stop_reason: reason, usage }),
      parts: output.parts(),
    }),
  };
}

const messages: ProviderMethod = {
  describe(given) {
    const request = objectOf(given);
    return {
      operation: 'chat',
      origin: 'auto.ai.anthropic',
      provider: 'anthropic',
      model: stringOf(request['model']),
      attributes: settingsOf(request),
      contents: () => inputAttributes(request['messages'], request['system'], request['tools']),
    };
  },
  answer: answerOf,
  reader: readMessage,
};

function answerOfText(given: unknown): Answer {
  const { id, model, completion, stop_reason: reason } = objectOf(given);
  const text = stringOf(completion);
  return {
    id: stringOf(id),
    model: stringOf(model),
    finishReasons: typeof reason === 'string' ? [reason] : [],
    parts: text === undefined ? [] : [[textPart(text)]],
  };
}

const completions: ProviderMethod = {
  describe(given) {
    const { max_tokens_to_sample: maxTokens, ...request } = objectOf(given);
    return {
      ...messages.describe(request, undefined),
      attributes: settingsOf({ ...request, maxTokens }),
      contents: () => inputAttributes(request['prompt']),
    };
  },
  answer: answerOfText,
  reader(outputs) {
    const output = new StreamedOutput(outputs);
    let last: Answer = {};
    return {
      add(given) {
        last = answerOfText(given);
        output.text(0, objectOf(given)['completion']);
      },
      answer: () => ({ ...last, parts: output.parts() }),
    };
  },
};

/**
 * A thread streams its turns through a request of its own making, whose answer only the stream
 * reads: `_start` is given what makes it.
 */
const startStream =
  (options: GenAiOptions): MethodChange =>
  (original, self, [create, ...rest]) => {
    const recorded = (...args: unknown[]): unknown =>
      callProvider(currentClient(), options, messages, create as AnyFunction, undefined, args);
    return Reflect.apply(original, self, [recorded, ...rest]);
  };

export function anthropicIntegration(options: GenAiOptions = {}): Integration {
  const methods = providerIntegration(
    'Anthropic',
    { 'anthropic.messages': messages, 'anthropic.completions': completions },
    options,
  );
  const loops = instrumentation('Anthropic', () =>
    stopAll([onCall('anthropic.stream', startStream(options)), followRunners(options)]),
  );
  return {
    name: 'Anthropic',
    setup(client) {
      methods.setup?.(client);
      loops.setup?.(client);
    },
  };
}

export function instrumentAnthropicClient<T extends object>(
  client: T,
  options: GenAiOptions = {},
): T {
  const made =
    (follow: (made: unknown) => void): MethodChange =>
    (original, self, args) => {
      const result: unknown = Reflect.apply(original, self, args);
      follow(result);
      return result;
    };
  const followThread = (thread: unknown): void => {
    replaceMethod(thread, '_stream', (original, self, args) => {
      replaceMethod(args[0], '_start', startStream(options));
      return Reflect.apply(original, self, args);
    });
    replaceMethod(
      thread,
      'toolRunner',
      made((runner) => {
        followRunner(runner, options);
      }),
    );
  };
  return changeMethods(client, {
    ...providerChanges(
      {
        'messages.create': messages,
        'beta.messages.create': messages,
        'completions.create': completions,
      },
      options,
    ),
    'beta.messages.thread': made(followThread),
    'beta.messages._toolRunnerThread': made((runs) => {
      followThread(objectOf(runs)['thread']);
    }),
    'beta.messages.toolRunner': made((runner) => {
      followRunner(runner, options);
    }),
    'beta.sessions.events.toolRunner': made((runner) => {
      followSessionRunner(runner, options);
    }),
  });
}
