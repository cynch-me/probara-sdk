import type { Integration } from '@probara/error-core';
import type { GenAiOptions } from './model-call.js';
import { chatMethod, embeddingsMethod } from './openai.js';
import { instrumentMethods, providerIntegration, type ProviderMethod } from './provider.js';

const MISTRAL = { provider: 'mistral_ai', origin: 'auto.ai.mistral' };
const chat = chatMethod(MISTRAL);
const embeddings = embeddingsMethod(MISTRAL);
const stream: ProviderMethod = {
  ...chat,
  describe(request) {
    const call = chat.describe(request);
    return { ...call, attributes: { ...call.attributes, 'gen_ai.request.stream': true } };
  },
};

export function mistralIntegration(options: GenAiOptions = {}): Integration {
  return providerIntegration(
    'Mistral',
    { 'mistral.chat': chat, 'mistral.stream': stream, 'mistral.embeddings': embeddings },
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
    },
    options,
  );
}
