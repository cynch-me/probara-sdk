import type { Integration } from '@probara/error-core';
import type { GenAiOptions } from './model-call.js';
import { chatMethod, embeddingsMethod } from './openai.js';
import { instrumentMethods, providerIntegration, type ProviderMethod } from './provider.js';
import { objectOf, stringOf } from './values.js';

const MISTRAL = { provider: 'mistral_ai', origin: 'auto.ai.mistral' };
const chat = chatMethod(MISTRAL);
const embeddings = embeddingsMethod(MISTRAL);
const stream: ProviderMethod = {
  ...chat,
  describe(request, client) {
    const call = chat.describe(request, client);
    return { ...call, attributes: { ...call.attributes, 'gen_ai.request.stream': true } };
  },
};

function agentMethod(method: ProviderMethod): ProviderMethod {
  return {
    ...method,
    describe(request, client) {
      const call = method.describe(request, client);
      const agent = stringOf(objectOf(request)['agentId']);
      return {
        ...call,
        operation: 'invoke_agent',
        target: agent,
        attributes: { ...call.attributes, 'gen_ai.agent.name': agent },
      };
    },
  };
}

const agent = agentMethod(chat);
const agentStream = agentMethod(stream);

export function mistralIntegration(options: GenAiOptions = {}): Integration {
  return providerIntegration(
    'Mistral',
    {
      'mistral.chat': chat,
      'mistral.stream': stream,
      'mistral.embeddings': embeddings,
      'mistral.agent': agent,
      'mistral.agent-stream': agentStream,
    },
    options,
  );
}

export function instrumentMistralClient<T extends object>(
  client: T,
  options: GenAiOptions = {},
): T {
  return instrumentMethods(
    client,
    {
      'chat.complete': chat,
      'chat.parse': chat,
      'chat.stream': stream,
      'chat.parseStream': stream,
      'embeddings.create': embeddings,
      'agents.complete': agent,
      'agents.stream': agentStream,
    },
    options,
  );
}
