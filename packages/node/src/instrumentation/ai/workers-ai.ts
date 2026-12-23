import { currentClient } from '../../sdk.js';
import { attempt } from '../lifecycle.js';
import type { AnyFunction } from '../load.js';
import { settled } from './agents.js';
import { encodeContent } from './content.js';
import { answerOfDecision, decisionCall } from './decide.js';
import { textPart, toolCallPart } from './messages.js';
import {
  canTrace,
  inputAttributes,
  isInsideModelCall,
  settingsOf,
  traceModelCall,
  usageOf,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
} from './model-call.js';
import { answerOfChat, readChat } from './openai.js';
import { StreamedOutput } from './output.js';
import { StreamWatch, watchedReadable, type AnswerReader } from './streams.js';
import { listOf, objectOf, stringOf } from './values.js';

const WORKERS_AI = { provider: 'cloudflare.workers_ai', origin: 'auto.ai.cloudflare.workers_ai' };
const DECIDES = /^(?:typesafe\/jev|@cf\/cloudflare\/clef)/;
const EXTRACTS = /^@cf\/cloudflare\/clairic/;
const MAX_LINE_LENGTH = 1_000_000;

function describe(given: unknown, inputs: unknown): ModelCall {
  const model = stringOf(given);
  const request = objectOf(inputs);
  const { messages, prompt, text, tools } = request;
  const asked = messages ?? prompt;
  if (model !== undefined && DECIDES.test(model)) {
    const evidence = request['state'] ?? request['input'];
    return decisionCall(WORKERS_AI, model, encodeContent(evidence), request['questions']);
  }
  const call = { ...WORKERS_AI, model, attributes: settingsOf(request) };
  if (model !== undefined && EXTRACTS.test(model)) {
    const contents = () => inputAttributes(encodeContent(request));
    return { ...call, operation: 'extract', contents };
  }
  const operation = asked === undefined && text !== undefined ? 'embeddings' : 'chat';
  return { ...call, operation, contents: () => inputAttributes(asked ?? text, undefined, tools) };
}

function answerOf(operation: string, given: unknown): Answer {
  const body = objectOf(given);
  if (operation === 'decide') return answerOfDecision(body['result'] ?? body);
  if (body['choices'] !== undefined) return answerOfChat(body);
  const { response: said, tool_calls: calls, usage, result } = body;
  const content = said ?? (operation === 'extract' ? result : undefined);
  const text = content === undefined || content === null ? undefined : encodeContent(content);
  return {
    usage: usageOf(usage),
    parts: [
      [
        ...(text === undefined || text === '' ? [] : [textPart(text)]),
        ...listOf(calls).map((call) => toolCallPart(objectOf(call))),
      ],
    ],
  };
}

/** Reads the events in the bytes of a stream, of the models of the platform or as OpenAI has them. */
function readEvents(outputs: boolean): AnswerReader {
  const decoder = new TextDecoder();
  const output = new StreamedOutput(outputs);
  const chat = readChat(outputs);
  let isChat = false;
  let usage: unknown;
  let calls = 0;
  let rest = '';
  const event = (line: string): void => {
    if (!line.startsWith('data:')) return;
    const data = objectOf(attempt(() => JSON.parse(line.slice(5)) as unknown));
    if (data['choices'] !== undefined) {
      isChat = true;
      chat.add(data);
      return;
    }
    usage = data['usage'] ?? usage;
    output.text(0, data['response']);
    for (const given of listOf(data['tool_calls'])) {
      const { id, name, arguments: input } = toolCallPart(objectOf(given));
      output.tool(calls, { id, name }, typeof input === 'string' ? input : JSON.stringify(input));
      calls += 1;
    }
  };
  return {
    add(chunk) {
      rest +=
        typeof chunk === 'string' ? chunk : decoder.decode(chunk as Uint8Array, { stream: true });
      const lines = rest.split(/\r?\n/);
      rest = (lines.pop() ?? '').slice(0, MAX_LINE_LENGTH);
      for (const line of lines) event(line);
    },
    answer() {
      return isChat ? chat.answer() : { usage: usageOf(usage), parts: output.parts() };
    },
  };
}

function follow(call: ModelSpan, operation: string, value: unknown): unknown {
  if (value instanceof ReadableStream && !value.locked && call.isOpen) {
    return watchedReadable(value, new StreamWatch(call, readEvents(call.recording.outputs)));
  }
  call.finish(() => (value instanceof Response ? {} : answerOf(operation, value)));
  return value;
}

function run(options: GenAiOptions, original: AnyFunction, self: object, args: unknown[]): unknown {
  const client = currentClient();
  const ask = (): unknown => Reflect.apply(original, self, args);
  if (!canTrace(client) || isInsideModelCall()) return ask();
  const described = attempt(() => describe(args[0], args[1]));
  if (described === undefined) return ask();
  const { call, result } = traceModelCall(client, described, options, ask);
  if (!(result instanceof Promise)) {
    return settled(call, result, (value) => {
      call.finish(() => answerOf(described.operation, value));
    });
  }
  return result.then(
    (value: unknown) => attempt(() => follow(call, described.operation, value)) ?? value,
    (error: unknown) => {
      call.fail(error);
      throw error;
    },
  );
}

/**
 * The AI binding of a Worker (`env.AI`), with a span for each model it runs. No module holds the
 * binding, so the SDK cannot follow it by itself.
 */
export function instrumentWorkersAiClient<T extends object>(
  binding: T,
  options: GenAiOptions = {},
): T {
  return new Proxy(binding, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name, target);
      if (typeof value !== 'function') return value;
      const own = Object.getOwnPropertyDescriptor(target, name);
      if (own?.configurable === false && own.writable === false) return value;
      const method = value as AnyFunction;
      return name === 'run'
        ? (...args: unknown[]) => run(options, method, target, args)
        : method.bind(target);
    },
  });
}
