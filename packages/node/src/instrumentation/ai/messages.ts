import { listOf, methodOf, objectOf, stringOf, type Json } from './values.js';

export interface Part {
  type: string;
  [key: string]: unknown;
}

export interface Message {
  role: string;
  parts: Part[];
  finish_reason?: string;
}

const ROLES: Readonly<Record<string, string>> = {
  human: 'user',
  ai: 'assistant',
  model: 'assistant',
  developer: 'system',
  toolResult: 'tool',
};
const TEXT_TYPES: ReadonlySet<unknown> = new Set([
  'text',
  'input_text',
  'output_text',
  'summary_text',
]);

const CALL_TYPES: ReadonlySet<unknown> = new Set([
  'tool_use',
  'tool-call',
  'tool_call',
  'toolCall',
]);

export const textPart = (content: string): Part => ({ type: 'text', content });

export function toolCallPart(call: Json): Part {
  const fn = objectOf(call['function']);
  return {
    type: 'tool_call',
    id: call['call_id'] ?? call['toolCallId'] ?? call['id'],
    name: fn['name'] ?? call['name'] ?? call['toolName'],
    arguments: fn['arguments'] ?? call['arguments'] ?? call['input'] ?? call['args'],
  };
}

function toolResultPart(id: unknown, result: unknown): Part {
  return { type: 'tool_call_response', id, result };
}

function partOf(raw: unknown): Part {
  if (typeof raw === 'string') return textPart(raw);
  const part = objectOf(raw);
  const { type } = part;
  if (typeof part['text'] === 'string') {
    if (part['thought'] === true || type === 'reasoning') {
      return { type: 'reasoning', content: part['text'] };
    }
    if (type === undefined || TEXT_TYPES.has(type)) return textPart(part['text']);
  }
  if (type === 'thinking') return { type: 'reasoning', content: part['thinking'] };
  if (type === 'refusal') return { type: 'refusal', content: part['refusal'] };
  if (CALL_TYPES.has(type)) return toolCallPart(part);
  if (type === 'tool_result') return toolResultPart(part['tool_use_id'], part['content']);
  if (type === 'tool-result')
    return toolResultPart(part['toolCallId'], part['output'] ?? part['result']);
  if (part['functionCall'] !== undefined) return toolCallPart(objectOf(part['functionCall']));
  if (part['functionResponse'] !== undefined) {
    const { id, name, response } = objectOf(part['functionResponse']);
    return toolResultPart(id ?? name, response);
  }
  return { ...part, type: typeof type === 'string' ? type : 'media' };
}

export function partsOf(content: unknown): Part[] {
  if (content === undefined || content === null || content === '') return [];
  return Array.isArray(content) ? content.map(partOf) : [partOf(content)];
}

export function messageOf(raw: unknown): Message {
  if (typeof raw === 'string') return { role: 'user', parts: [textPart(raw)] };
  const message = objectOf(raw);
  if (message['type'] === 'function_call') {
    return { role: 'assistant', parts: [toolCallPart(message)] };
  }
  if (message['type'] === 'function_call_output') {
    return { role: 'tool', parts: [toolResultPart(message['call_id'], message['output'])] };
  }
  if (message['type'] === 'reasoning') {
    return { role: 'assistant', parts: [{ type: 'reasoning', content: message['summary'] }] };
  }
  const kind = methodOf(message, 'getType') ?? methodOf(message, '_getType');
  const role = stringOf(kind?.call(message)) ?? stringOf(message['role']) ?? 'user';
  const answers = message['tool_call_id'] ?? message['toolCallId'];
  const parts =
    answers === undefined
      ? partsOf(message['parts'] ?? message['content'])
      : [toolResultPart(answers, message['content'])];
  const calls = listOf(message['tool_calls'] ?? message['toolCalls']);
  const known = new Set(parts.filter(({ type }) => type === 'tool_call').map(({ id }) => id));
  const added = calls
    .map((call) => toolCallPart(objectOf(call)))
    .filter(({ id }) => !known.has(id));
  return { role: ROLES[role] ?? role, parts: [...parts, ...added] };
}

export interface Conversation {
  messages: Message[];
  system: Part[];
}

export function conversationOf(input: unknown, system?: unknown): Conversation {
  const messages = (Array.isArray(input) ? input : [input ?? []].flat()).map(messageOf);
  const given = partsOf(objectOf(system)['parts'] ?? system);
  if (given.length > 0) return { messages, system: given };
  const [first] = messages;
  return first?.role === 'system'
    ? { messages: messages.slice(1), system: first.parts }
    : { messages, system: [] };
}
