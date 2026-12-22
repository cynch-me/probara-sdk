import type { Integration } from '@probara/error-core';
import {
  inputAttributes,
  settingsOf,
  type Answer,
  type GenAiOptions,
  type Usage,
} from './model-call.js';
import { partsOf, textPart } from './messages.js';
import { StreamedOutput } from './output.js';
import { instrumentMethods, providerIntegration, type ProviderMethod } from './provider.js';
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

function answerOf(given: unknown): Answer {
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

function readMessage(outputs: boolean): AnswerReader {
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

export function anthropicIntegration(options: GenAiOptions = {}): Integration {
  return providerIntegration(
    'Anthropic',
    { 'anthropic.messages': messages, 'anthropic.completions': completions },
    options,
  );
}

export function instrumentAnthropicClient<T extends object>(
  client: T,
  options: GenAiOptions = {},
): T {
  return instrumentMethods(
    client,
    {
      'messages.create': messages,
      'beta.messages.create': messages,
      'completions.create': completions,
    },
    options,
  );
}
