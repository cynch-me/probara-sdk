import type { Client, Integration, RecordingSpan } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { stopAll } from '../calls.js';
import { KEEP_OPEN, followChannel, type Outcome } from '../channel.js';
import { instrumentation } from '../lifecycle.js';
import { onCall } from '../load.js';
import { agentCall, finishTool, toolCall } from './agents.js';
import { partsOf, toolCallPart } from './messages.js';
import {
  canTrace,
  inputAttributes,
  isInsideModelCall,
  openModelSpan,
  settingsOf,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
  type Usage,
} from './model-call.js';
import { StreamedOutput } from './output.js';
import { StreamWatch, watchedReadable, type AnswerReader } from './streams.js';
import { listOf, numberOf, objectOf, stringOf, type Json } from './values.js';
import {
  VERCEL_ORIGIN,
  createVercelTracer,
  providerOf,
  type VercelTracer,
} from './vercel-tracer.js';

const CHANNEL = 'ai:telemetry';
const INFERENCES: Readonly<Record<string, string>> = {
  languageModelCall: 'chat',
  embed: 'embeddings',
  embedMany: 'embeddings',
  rerank: 'rerank',
  experimental_decide: 'decide',
  experimental_extract: 'extract',
};

function callOf(type: string, event: Json): ModelCall | undefined {
  const functionId = stringOf(event['functionId']);
  const input = event['messages'] ?? event['value'] ?? event['values'] ?? event['query'];
  const contents = () => inputAttributes(input, event['instructions'], event['tools']);
  const asked = {
    provider: providerOf(event['provider']),
    model: stringOf(event['modelId']),
    attributes: { ...settingsOf(event), 'gen_ai.function_id': functionId },
  };
  if (type === 'executeTool') {
    const tool = objectOf(event['toolCall']);
    return toolCall(VERCEL_ORIGIN, {
      name: stringOf(tool['toolName']) ?? 'tool',
      id: stringOf(tool['toolCallId']),
      input: tool['input'],
    });
  }
  if (type === 'generateText' || type === 'streamText') {
    return {
      ...agentCall(VERCEL_ORIGIN, functionId, asked.attributes, contents),
      ...asked,
      attributes: { ...asked.attributes, 'gen_ai.agent.name': functionId },
    };
  }
  const operation = INFERENCES[type];
  return operation === undefined || isInsideModelCall()
    ? undefined
    : { operation, origin: VERCEL_ORIGIN, ...asked, contents };
}

function usageOf(given: unknown): Usage {
  const usage = objectOf(given);
  const input = objectOf(usage['inputTokens']);
  const output = objectOf(usage['outputTokens']);
  return {
    input: numberOf(input['total']) ?? numberOf(usage['tokens']),
    output: numberOf(output['total']),
    cacheRead: numberOf(input['cacheRead']),
    cacheCreation: numberOf(input['cacheWrite']),
    reasoning: numberOf(output['reasoning']),
  };
}

function reasonsOf(given: unknown): string[] {
  const reason = stringOf(given) ?? stringOf(objectOf(given)['unified']);
  return reason === undefined ? [] : [reason];
}

function answerOf(given: unknown): Answer {
  const result = objectOf(given);
  const response = objectOf(result['response']);
  return {
    id: stringOf(response['id']),
    model: stringOf(response['modelId']),
    finishReasons: reasonsOf(result['finishReason']),
    usage: usageOf(result['usage']),
    parts: [partsOf(result['content'])],
  };
}

function readStream(outputs: boolean): AnswerReader {
  const output = new StreamedOutput(outputs);
  let last: Answer = {};
  return {
    add(given) {
      const chunk = objectOf(given);
      switch (chunk['type']) {
        case 'text-delta':
          output.text(0, chunk['delta']);
          break;
        case 'tool-call': {
          const { id, name, arguments: input } = toolCallPart(chunk);
          output.tool(id, { id, name }, typeof input === 'string' ? input : JSON.stringify(input));
          break;
        }
        case 'response-metadata':
          last = {
            ...last,
            id: stringOf(chunk['id']) ?? last.id,
            model: stringOf(chunk['modelId']) ?? last.model,
          };
          break;
        case 'finish':
          last = {
            ...last,
            finishReasons: reasonsOf(chunk['finishReason']),
            usage: usageOf(chunk['usage']),
          };
          break;
        case 'error':
          last = { ...last, failed: 'AI_APICallError' };
          break;
      }
    },
    answer: () => ({ ...last, parts: output.parts() }),
  };
}

function close(call: ModelSpan, type: string, outcome: Outcome): unknown {
  const { error, result } = outcome;
  if (error !== undefined) {
    call.fail(error);
    return undefined;
  }
  if (type === 'executeTool') {
    finishTool(call, objectOf(objectOf(result)['output'])['output']);
    return undefined;
  }
  if (type in INFERENCES) {
    const holder = objectOf(result) as { stream?: unknown };
    if (holder.stream instanceof ReadableStream) {
      const watch = new StreamWatch(call, readStream(call.recording.outputs));
      holder.stream = watchedReadable(holder.stream, watch);
      return KEEP_OPEN;
    }
    call.finish(() => answerOf(result));
    return undefined;
  }
  call.finish(() => ({
    parts: [partsOf(objectOf(listOf(objectOf(result)['steps']).at(-1))['content'])],
  }));
  return undefined;
}

function follow(client: Client, options: GenAiOptions): () => void {
  const calls = new WeakMap<RecordingSpan, { call: ModelSpan; type: string }>();
  return followChannel(
    client,
    CHANNEL,
    (context) => {
      const { type, event: given } = context as { type: string; event: unknown };
      const event = objectOf(given);
      const described = callOf(type, event);
      if (described === undefined) return undefined;
      const asked = event as Pick<GenAiOptions, 'recordInputs' | 'recordOutputs'>;
      const call = openModelSpan(client, described, {
        recordInputs: asked.recordInputs ?? options.recordInputs,
        recordOutputs: asked.recordOutputs ?? options.recordOutputs,
      });
      if (call.span !== undefined) calls.set(call.span, { call, type });
      return call.span;
    },
    (span, outcome) => {
      const known = calls.get(span);
      return known === undefined ? undefined : close(known.call, known.type, outcome);
    },
    () => canTrace(client),
  );
}

export interface VercelAiTelemetryOptions extends GenAiOptions {
  functionId?: string;
}

export interface VercelAiTelemetry {
  isEnabled: true;
  recordInputs: boolean;
  recordOutputs: boolean;
  functionId?: string;
  tracer: VercelTracer & Record<never, never>;
}

export function vercelAiTelemetry(options: VercelAiTelemetryOptions = {}): VercelAiTelemetry {
  const { recordInputs, recordOutputs, functionId } = options;
  const usual = currentClient()?.telemetry.dataCollection.genAI;
  return {
    isEnabled: true,
    recordInputs: (recordInputs ?? usual?.inputs ?? false) !== false,
    recordOutputs: (recordOutputs ?? usual?.outputs ?? false) !== false,
    ...(functionId === undefined ? {} : { functionId }),
    tracer: createVercelTracer({ recordInputs, recordOutputs }),
  };
}

export function vercelAiIntegration(options: GenAiOptions = {}): Integration {
  return instrumentation('VercelAI', (client) =>
    stopAll([
      follow(client, options),
      onCall('ai.call', (original, self, args) => {
        const [given, ...others] = args;
        const asked = objectOf(objectOf(given)['experimental_telemetry']);
        if (!canTrace(client) || asked['isEnabled'] === false || asked['tracer'] !== undefined) {
          return Reflect.apply(original, self, args);
        }
        const telemetry = { ...asked, ...vercelAiTelemetry({ ...options, ...asked }) };
        const changed = { ...objectOf(given), experimental_telemetry: telemetry };
        return Reflect.apply(original, self, [changed, ...others]);
      }),
    ]),
  );
}
