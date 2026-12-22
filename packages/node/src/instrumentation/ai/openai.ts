import type { Integration } from '@probara/error-core';
import { answerOfDecision, decisionCall } from './decide.js';
import {
  inputAttributes,
  settingsOf,
  usageOf,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type Usage,
} from './model-call.js';
import { messageOf, type Part } from './messages.js';
import { StreamedOutput } from './output.js';
import {
  NO_STREAM,
  instrumentMethods,
  providerIntegration,
  type ProviderMethod,
} from './provider.js';
import type { AnswerReader } from './streams.js';
import { listOf, objectOf, stringOf } from './values.js';

interface Provider {
  provider: string;
  origin: string;
}

const conversationId = (value: unknown): string | undefined =>
  stringOf(value) ?? stringOf(objectOf(value)['id']);

function describeCall(
  { provider, origin }: Provider,
  operation: string,
  given: unknown,
): ModelCall {
  const request = objectOf(given);
  const input = request['messages'] ?? request['input'] ?? request['inputs'];
  const isEmbedding = operation === 'embeddings';
  return {
    operation,
    origin,
    provider,
    model: stringOf(request['model']),
    attributes: {
      ...settingsOf(request),
      ...(isEmbedding ? {} : { 'gen_ai.conversation.id': conversationId(request['conversation']) }),
    },
    contents: () => inputAttributes(input, request['instructions'], request['tools']),
  };
}

const reasonOf = (choice: unknown): string | undefined => {
  const { finish_reason: reason, finishReason } = objectOf(choice);
  return stringOf(reason) ?? stringOf(finishReason);
};

export function answerOfChat(given: unknown): Answer {
  const response = objectOf(given);
  const choices = listOf(response['choices']);
  return {
    id: stringOf(response['id']),
    model: stringOf(response['model']),
    finishReasons: choices.flatMap((choice) => reasonOf(choice) ?? []),
    usage: usageOf(response['usage']),
    parts: choices.map((choice) => messageOf(objectOf(choice)['message']).parts),
  };
}

export function readChat(outputs: boolean): AnswerReader {
  const output = new StreamedOutput(outputs);
  const reasons: string[] = [];
  let id: string | undefined;
  let model: string | undefined;
  let usage: Usage = {};
  return {
    add(given) {
      const event = objectOf(given);
      const chunk = event['choices'] === undefined ? objectOf(event['data'] ?? event) : event;
      id ??= stringOf(chunk['id']);
      model ??= stringOf(chunk['model']);
      const counted = chunk['usage'] ?? objectOf(chunk['x_groq'])['usage'];
      if (counted !== undefined && counted !== null) usage = usageOf(counted);
      for (const given of listOf(chunk['choices'])) {
        const choice = objectOf(given);
        const delta = objectOf(choice['delta']);
        const reason = reasonOf(choice);
        if (reason !== undefined) reasons.push(reason);
        output.text(choice['index'], delta['content']);
        for (const [position, tool] of listOf(
          delta['tool_calls'] ?? delta['toolCalls'],
        ).entries()) {
          const call = objectOf(tool);
          const fn = objectOf(call['function']);
          output.tool(
            call['index'] ?? position,
            { id: call['id'], name: fn['name'] },
            fn['arguments'],
          );
        }
      }
    },
    answer: () => ({ id, model, finishReasons: reasons, usage, parts: output.parts() }),
  };
}

function partsOfResponse(items: readonly unknown[]): Part[] {
  return items.flatMap((item) => messageOf(item).parts);
}

function answerOfResponse(given: unknown): Answer {
  const response = objectOf(given);
  const status = stringOf(response['status']);
  const incomplete = stringOf(objectOf(response['incomplete_details'])['reason']);
  const reason = incomplete ?? (status === 'in_progress' ? undefined : status);
  return {
    id: stringOf(response['id']),
    model: stringOf(response['model']),
    finishReasons: reason === undefined ? [] : [reason],
    usage: usageOf(response['usage']),
    parts: [partsOfResponse(listOf(response['output']))],
    failed:
      status === 'failed' ? (stringOf(objectOf(response['error'])['code']) ?? 'Error') : undefined,
  };
}

function readResponse(outputs: boolean): AnswerReader {
  const output = new StreamedOutput(outputs);
  let last: unknown;
  let isWhole = false;
  return {
    add(given) {
      const event = objectOf(given);
      if (event['response'] !== undefined) last = event['response'];
      const type = event['type'];
      if (/^response\.(?:completed|incomplete|failed)$/.test(String(type))) isWhole = true;
      const place = event['output_index'];
      if (type === 'response.output_text.delta') output.text(0, event['delta']);
      if (type === 'response.function_call_arguments.delta') output.tool(place, {}, event['delta']);
      const item = objectOf(event['item']);
      if (type === 'response.output_item.added' && item['type'] === 'function_call') {
        output.tool(place, { id: item['call_id'], name: item['name'] }, '');
      }
    },
    answer: () => {
      const answer = answerOfResponse(last);
      return isWhole ? answer : { ...answer, parts: output.parts() };
    },
  };
}

function answerOfEmbeddings(given: unknown): Answer {
  const response = objectOf(given);
  return { model: stringOf(response['model']), usage: usageOf(response['usage']) };
}

export function chatMethod(provider: Provider): ProviderMethod {
  return {
    describe: (request) => describeCall(provider, 'chat', request),
    answer: answerOfChat,
    reader: readChat,
  };
}

export function embeddingsMethod(provider: Provider): ProviderMethod {
  return {
    describe: (request) => describeCall(provider, 'embeddings', request),
    answer: answerOfEmbeddings,
    reader: NO_STREAM,
  };
}

const OPENAI: Provider = { provider: 'openai', origin: 'auto.ai.openai' };
const GROQ: Provider = { provider: 'groq', origin: 'auto.ai.groq' };
const TOGETHER: Provider = { provider: 'together_ai', origin: 'auto.ai.together' };
const chat = chatMethod(OPENAI);
const embeddings = embeddingsMethod(OPENAI);
const responses: ProviderMethod = {
  describe: (request) => describeCall(OPENAI, 'chat', request),
  answer: answerOfResponse,
  reader: readResponse,
};

const conversations: ProviderMethod = {
  describe: (request) => describeCall(OPENAI, 'chat', { input: objectOf(request)['items'] }),
  answer: (given) => ({ conversationId: stringOf(objectOf(given)['id']) }),
  reader: NO_STREAM,
};
const decisions: ProviderMethod = {
  describe(request) {
    const { model, input, questions } = objectOf(request);
    return decisionCall(OPENAI, stringOf(model), input, questions);
  },
  answer: answerOfDecision,
  reader: NO_STREAM,
};

export function openAiIntegration(options: GenAiOptions = {}): Integration {
  return providerIntegration(
    'OpenAI',
    {
      'openai.chat': chat,
      'openai.responses': responses,
      'openai.embeddings': embeddings,
      'openai.conversations': conversations,
      'openai.decisions': decisions,
    },
    options,
  );
}

export function groqIntegration(options: GenAiOptions = {}): Integration {
  return providerIntegration(
    'Groq',
    { 'groq.chat': chatMethod(GROQ), 'groq.embeddings': embeddingsMethod(GROQ) },
    options,
  );
}

export function togetherIntegration(options: GenAiOptions = {}): Integration {
  return providerIntegration(
    'Together',
    { 'together.chat': chatMethod(TOGETHER), 'together.embeddings': embeddingsMethod(TOGETHER) },
    options,
  );
}

export function instrumentOpenAiClient<T extends object>(client: T, options: GenAiOptions = {}): T {
  return instrumentMethods(
    client,
    {
      'chat.completions.create': chat,
      'responses.create': responses,
      'embeddings.create': embeddings,
      'conversations.create': conversations,
      'decisions.create': decisions,
    },
    options,
  );
}

export function instrumentGroqClient<T extends object>(client: T, options: GenAiOptions = {}): T {
  return instrumentMethods(
    client,
    { 'chat.completions.create': chatMethod(GROQ), 'embeddings.create': embeddingsMethod(GROQ) },
    options,
  );
}

export function instrumentTogetherClient<T extends object>(
  client: T,
  options: GenAiOptions = {},
): T {
  return instrumentMethods(
    client,
    {
      'chat.completions.create': chatMethod(TOGETHER),
      'embeddings.create': embeddingsMethod(TOGETHER),
    },
    options,
  );
}
