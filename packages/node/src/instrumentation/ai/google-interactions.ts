import { answerOfDecision, decisionCall } from './decide.js';
import { partsOf, toolCallPart, type Part } from './messages.js';
import {
  inputAttributes,
  settingsOf,
  type Answer,
  type ModelCall,
  type Usage,
} from './model-call.js';
import { StreamedOutput } from './output.js';
import { NO_STREAM, type ProviderMethod } from './provider.js';
import type { AnswerReader } from './streams.js';
import { listOf, numberOf, objectOf, stringOf } from './values.js';

const GOOGLE = { provider: 'google_genai', origin: 'auto.ai.google_genai' };
const CONTENTS: ReadonlySet<unknown> = new Set(['text', 'image', 'audio', 'video', 'document']);
const SPEAKERS: Readonly<Record<string, string>> = {
  user_input: 'user',
  model_output: 'assistant',
};

/** The turns, steps or bare contents of an interaction, as messages; its thoughts are left out. */
function messagesOf(input: unknown): unknown[] {
  const messages: unknown[] = [];
  const bare: unknown[] = [];
  for (const given of [input ?? []].flat() as unknown[]) {
    const item = objectOf(given);
    const type = String(item['type']);
    const role = stringOf(item['role']) ?? SPEAKERS[type];
    if (role !== undefined) messages.push({ role, content: item['content'] });
    else if (type === 'function_call') messages.push(item);
    else if (type === 'function_result') {
      const { call_id: id, result: output } = item;
      messages.push({ type: 'function_call_output', call_id: id, output });
    } else if (typeof given === 'string' || CONTENTS.has(type)) bare.push(given);
  }
  return bare.length === 0 ? messages : [...messages, { role: 'user', content: bare }];
}

function describe(given: unknown): ModelCall {
  const request = objectOf(given);
  const agent = stringOf(request['agent']);
  const isStream = request['stream'] === true;
  return {
    ...GOOGLE,
    operation: agent === undefined ? 'chat' : 'invoke_agent',
    model: stringOf(request['model']),
    target: agent,
    attributes: {
      ...settingsOf(request['generation_config']),
      'gen_ai.agent.name': agent,
      'gen_ai.request.stream': isStream ? true : undefined,
    },
    contents: () =>
      inputAttributes(
        messagesOf(request['input']),
        request['system_instruction'],
        request['tools'],
      ),
  };
}

const sum = (...counts: readonly (number | undefined)[]): number | undefined =>
  counts.every((count) => count === undefined)
    ? undefined
    : counts.reduce<number>((total, count) => total + (count ?? 0), 0);

function usageOf(given: unknown): Usage {
  const usage = objectOf(given);
  const count = (name: string): number | undefined => numberOf(usage[`total_${name}`]);
  return {
    input: sum(count('input_tokens'), count('tool_use_tokens')),
    output: sum(count('output_tokens'), count('thought_tokens')),
    total: count('tokens'),
    cacheRead: count('cached_tokens'),
    reasoning: count('thought_tokens'),
  };
}

function saidIn(step: unknown): Part[] {
  const { type, content } = objectOf(step);
  if (type === 'model_output') return partsOf(content);
  if (type === 'function_call') return [toolCallPart(objectOf(step))];
  return CONTENTS.has(type) ? partsOf([step]) : [];
}

function answerOf(given: unknown): Answer {
  const interaction = objectOf(given);
  const status = stringOf(interaction['status']);
  return {
    id: stringOf(interaction['id']),
    model: stringOf(interaction['model']),
    finishReasons: status === undefined || status === 'in_progress' ? [] : [status],
    usage: usageOf(interaction['usage']),
    parts: [listOf(interaction['steps'] ?? interaction['outputs']).flatMap(saidIn)],
    failed: status === 'failed' ? 'Error' : undefined,
  };
}

function readInteraction(outputs: boolean): AnswerReader {
  const output = new StreamedOutput(outputs);
  let last: unknown;
  let failed: string | undefined;
  const addCall = (index: unknown, call: unknown): void => {
    const { id, name, arguments: given } = objectOf(call);
    const isEmpty = Object.keys(objectOf(given)).length === 0;
    output.tool(index, { id, name }, isEmpty ? '' : JSON.stringify(given));
  };
  return {
    add(given) {
      const event = objectOf(given);
      const { index, step, delta: added } = event;
      if (event['interaction'] !== undefined) last = event['interaction'];
      if (event['event_type'] === 'error') {
        failed = stringOf(objectOf(event['error'])['code']) ?? 'Error';
      }
      if (objectOf(step)['type'] === 'function_call') addCall(index, step);
      const delta = objectOf(added);
      if (delta['type'] === 'text') output.text(0, delta['text']);
      if (delta['type'] === 'arguments_delta') output.tool(index, {}, delta['arguments']);
      if (delta['type'] === 'function_call') addCall(delta['id'] ?? index, delta);
    },
    answer() {
      const answer = answerOf(last);
      return { ...answer, parts: output.parts(), failed: failed ?? answer.failed };
    },
  };
}

export const interactions: ProviderMethod = { describe, answer: answerOf, reader: readInteraction };

export const decisions: ProviderMethod = {
  describe(given) {
    const { model, input, questions } = objectOf(given);
    return decisionCall(GOOGLE, stringOf(model), messagesOf(input), questions);
  },
  answer: (given) => answerOfDecision(given, usageOf(objectOf(given)['usage'])),
  reader: NO_STREAM,
};
