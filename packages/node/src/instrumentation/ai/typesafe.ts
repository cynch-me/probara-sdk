import type { Integration } from '@probara/error-core';
import { encodeContent } from './content.js';
import { answerOfDecision, decisionCall } from './decide.js';
import type { GenAiOptions } from './model-call.js';
import {
  NO_STREAM,
  instrumentMethods,
  providerIntegration,
  type ProviderMethod,
} from './provider.js';
import { objectOf, stringOf } from './values.js';

const systemOne: ProviderMethod = {
  describe(given, client) {
    const { model, state, questions } = objectOf(given);
    const asked = stringOf(model) ?? stringOf(objectOf(client)['defaultModel']);
    const place = { provider: 'typesafe', origin: 'auto.ai.typesafe' };
    return decisionCall(place, asked, encodeContent(state), questions);
  },
  answer: answerOfDecision,
  reader: NO_STREAM,
};

export function typeSafeIntegration(options: GenAiOptions = {}): Integration {
  return providerIntegration('TypeSafe', { 'typesafe.decide': systemOne }, options);
}

export function instrumentTypeSafeClient<T extends object>(
  client: T,
  options: GenAiOptions = {},
): T {
  return instrumentMethods(client, { systemOne }, options);
}
