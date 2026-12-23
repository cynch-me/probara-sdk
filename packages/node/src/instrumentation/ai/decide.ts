import type { Attributes } from '@probara/error-core';
import { encodeMessages } from './content.js';
import { conversationOf } from './messages.js';
import { usageOf, type Answer, type ModelCall, type Usage } from './model-call.js';
import { objectOf, stringOf } from './values.js';

function decisionInput(evidence: unknown, questions: unknown): Attributes {
  const { messages, system } = conversationOf(evidence);
  const asked = { type: 'questions', questions };
  const last = messages.at(-1);
  return {
    'gen_ai.input.messages': encodeMessages([
      ...(system.length === 0 ? [] : [{ role: 'system', parts: system }]),
      ...(last?.role === 'user'
        ? [...messages.slice(0, -1), { ...last, parts: [...last.parts, asked] }]
        : [...messages, { role: 'user', parts: [asked] }]),
    ]),
  };
}

export function decisionCall(
  { provider, origin }: { provider: string; origin: string },
  model: string | undefined,
  evidence: unknown,
  questions: unknown,
): ModelCall {
  return {
    operation: 'decide',
    origin,
    provider,
    model,
    contents: () => decisionInput(evidence, questions),
  };
}

export function answerOfDecision(given: unknown, usage?: Usage): Answer {
  const { id, model, answers, usage: counted } = objectOf(given);
  return {
    id: stringOf(id),
    model: stringOf(model),
    usage: usage ?? usageOf(counted),
    parts: answers === undefined ? [] : [[{ type: 'answers', answers }]],
  };
}
