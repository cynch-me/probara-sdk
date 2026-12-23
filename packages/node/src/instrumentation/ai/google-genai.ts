import type { Integration } from '@probara/error-core';
import { decisions, interactions } from './google-interactions.js';
import {
  inputAttributes,
  settingsOf,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type Usage,
} from './model-call.js';
import { partsOf, toolCallPart } from './messages.js';
import { StreamedOutput } from './output.js';
import { instrumentMethods, providerIntegration, type ProviderMethod } from './provider.js';
import type { AnswerReader } from './streams.js';
import { listOf, numberOf, objectOf, stringOf } from './values.js';

function describe(operation: string, given: unknown, isStream = false): ModelCall {
  const request = objectOf(given);
  const config = objectOf(request['config']);
  const { contents, content } = request;
  const input = contents ?? content;
  const isBare = Array.isArray(input)
    ? !input.some((entry) => objectOf(entry)['parts'] !== undefined)
    : objectOf(input)['parts'] === undefined;
  return {
    operation,
    origin: 'auto.ai.google_genai',
    provider: 'google_genai',
    model: stringOf(request['model']),
    attributes: { ...settingsOf(config), ...(isStream ? { 'gen_ai.request.stream': true } : {}) },
    contents: () =>
      inputAttributes(
        isBare && operation !== 'embeddings' ? [{ role: 'user', content: input }] : input,
        config['systemInstruction'],
        config['tools'],
      ),
  };
}

function usageOf(given: unknown): Usage {
  const usage = objectOf(given);
  const said = numberOf(usage['candidatesTokenCount']);
  const reasoning = numberOf(usage['thoughtsTokenCount']);
  return {
    input: numberOf(usage['promptTokenCount']),
    output:
      said === undefined && reasoning === undefined ? undefined : (said ?? 0) + (reasoning ?? 0),
    total: numberOf(usage['totalTokenCount']),
    cacheRead: numberOf(usage['cachedContentTokenCount']),
    reasoning,
  };
}

function answerOf(given: unknown): Answer {
  const response = objectOf(given);
  const candidates = listOf(response['candidates']).map(objectOf);
  const blocked = stringOf(objectOf(response['promptFeedback'])['blockReason']);
  const reasons = candidates.flatMap((candidate) => stringOf(candidate['finishReason']) ?? []);
  return {
    id: stringOf(response['responseId']),
    model: stringOf(response['modelVersion']),
    finishReasons: reasons.length === 0 && blocked !== undefined ? [blocked] : reasons,
    usage: usageOf(response['usageMetadata']),
    parts: candidates.map((candidate) => partsOf(objectOf(candidate['content'])['parts'])),
  };
}

function readContent(outputs: boolean): AnswerReader {
  const output = new StreamedOutput(outputs);
  let last: Answer = {};
  let calls = 0;
  return {
    add(given) {
      const chunk = answerOf(given);
      last = {
        id: chunk.id ?? last.id,
        model: chunk.model ?? last.model,
        finishReasons: [...(last.finishReasons ?? []), ...(chunk.finishReasons ?? [])],
        usage: chunk.usage?.input === undefined ? (last.usage ?? {}) : chunk.usage,
      };
      for (const [index, parts] of (chunk.parts ?? []).entries()) {
        for (const part of parts) {
          if (part.type === 'text') output.text(index, part['content']);
          if (part.type !== 'tool_call') continue;
          const { id, name, arguments: given } = toolCallPart(part);
          output.tool(calls, { id, name }, JSON.stringify(given ?? {}));
          calls += 1;
        }
      }
    },
    answer: () => ({ ...last, parts: output.parts() }),
  };
}

const generate: ProviderMethod = {
  describe: (request) => describe('generate_content', request),
  answer: answerOf,
  reader: readContent,
};
const stream: ProviderMethod = {
  ...generate,
  describe: (request) => describe('generate_content', request, true),
};
const embed: ProviderMethod = {
  describe: (request) => describe('embeddings', request),
  answer(given) {
    const counts = listOf(objectOf(given)['embeddings']).flatMap(
      (entry) => numberOf(objectOf(objectOf(entry)['statistics'])['tokenCount']) ?? [],
    );
    const input = counts.reduce((sum, count) => sum + count, 0);
    return { usage: counts.length === 0 ? {} : { input } };
  },
  reader: readContent,
};

export function googleGenAiIntegration(options: GenAiOptions = {}): Integration {
  return providerIntegration(
    'GoogleGenAI',
    {
      'google.generate': generate,
      'google.stream': stream,
      'google.embed': embed,
      'google.interactions': interactions,
      'google.decisions': decisions,
    },
    options,
  );
}

export function instrumentGoogleGenAiClient<T extends object>(
  client: T,
  options: GenAiOptions = {},
): T {
  return instrumentMethods(
    client,
    {
      'models.generateContentInternal': generate,
      'models.generateContentStreamInternal': stream,
      'models.embedContentInternal': embed,
      'interactions.create': interactions,
      'decisions.create': decisions,
    },
    options,
  );
}
