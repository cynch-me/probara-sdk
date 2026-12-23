import type { Attributes, AttributeValue, Client, SpanContext } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { inside } from '../calls.js';
import { agentCall, toolCall } from './agents.js';
import { encodeContent } from './content.js';
import { messageOf, partsOf } from './messages.js';
import {
  canTrace,
  inputAttributes,
  openModelSpan,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
} from './model-call.js';
import { listOf, numberOf, objectOf, stringOf, type Json } from './values.js';

export const VERCEL_ORIGIN = 'auto.vercelai';

export const providerOf = (provider: unknown): string | undefined =>
  stringOf(stringOf(provider)?.split('.')[0]);

function decoded(value: unknown): unknown {
  try {
    return typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  } catch {
    return value;
  }
}

const REQUEST = 'gen_ai.request.';

function requestAttributes(given: Json): Attributes {
  return Object.fromEntries(
    Object.entries(given)
      .filter(([key, value]) => key.startsWith(REQUEST) && value !== undefined)
      .map(([key, value]) => [
        key,
        Array.isArray(value) ? JSON.stringify(value) : (value as AttributeValue),
      ]),
  );
}

function agentOf(given: Json): ModelCall {
  const name = stringOf(given['ai.telemetry.functionId']);
  return {
    ...agentCall(VERCEL_ORIGIN, name, { 'gen_ai.function_id': name }, () => {
      const prompt = objectOf(decoded(given['ai.prompt']));
      return inputAttributes(prompt['messages'] ?? prompt['prompt'], prompt['system']);
    }),
    provider: providerOf(given['ai.model.provider']),
    model: stringOf(given['ai.model.id']),
  };
}

function inferenceOf(operation: string, given: Json): ModelCall {
  return {
    operation,
    origin: VERCEL_ORIGIN,
    provider: providerOf(given['ai.model.provider']),
    model: stringOf(given['ai.model.id']),
    attributes: {
      ...requestAttributes(given),
      'gen_ai.function_id': stringOf(given['ai.telemetry.functionId']),
    },
    contents: () =>
      inputAttributes(
        decoded(given['ai.prompt.messages']) ?? listOf(given['ai.values']).map(decoded),
        undefined,
        given['ai.prompt.tools'] === undefined
          ? undefined
          : listOf(given['ai.prompt.tools']).map(decoded),
      ),
  };
}

function callOf(name: string, given: Json): ModelCall | undefined {
  if (name === 'ai.toolCall') {
    return toolCall(VERCEL_ORIGIN, {
      name: stringOf(given['ai.toolCall.name']) ?? 'tool',
      id: stringOf(given['ai.toolCall.id']),
      input: given['ai.toolCall.args'],
    });
  }
  if (/\.do(?:Generate|Stream)$/.test(name)) return inferenceOf('chat', given);
  if (name.endsWith('.doEmbed')) return inferenceOf('embeddings', given);
  if (name.endsWith('.doRerank')) return inferenceOf('rerank', given);
  return /^ai\.(?:generate|stream)(?:Text|Object)$/.test(name) ? agentOf(given) : undefined;
}

function answerOf(given: Json, isInference: boolean): Answer {
  const reason = stringOf(given['ai.response.finishReason']);
  const text = given['ai.response.text'] ?? given['ai.response.object'];
  const calls = decoded(given['ai.response.toolCalls']);
  const usage = (...names: string[]): number | undefined =>
    numberOf(names.map((name) => given[`ai.usage.${name}`]).find((value) => value !== undefined));
  return {
    id: stringOf(given['ai.response.id']),
    model: stringOf(given['ai.response.model']),
    finishReasons: reason === undefined ? [] : [reason],
    parts: [[...partsOf(text), ...messageOf({ role: 'assistant', tool_calls: calls }).parts]],
    usage: isInference
      ? {
          input: usage('inputTokens', 'promptTokens', 'tokens'),
          output: usage('outputTokens', 'completionTokens'),
          cacheRead: usage('cachedInputTokens', 'inputTokenDetails.cacheReadTokens'),
          cacheCreation: usage('inputTokenDetails.cacheWriteTokens'),
          reasoning: usage('reasoningTokens', 'outputTokenDetails.reasoningTokens'),
        }
      : {},
  };
}

class TracedCall {
  #given: Json;
  #failure: unknown;

  constructor(
    readonly name: string,
    readonly call: ModelSpan | undefined,
    given: Json,
  ) {
    this.#given = given;
  }

  spanContext(): SpanContext {
    return (
      this.call?.span?.spanContext() ?? {
        traceId: '0'.repeat(32),
        spanId: '0'.repeat(16),
        traceFlags: 0,
      }
    );
  }

  isRecording(): boolean {
    return this.call?.isOpen === true;
  }

  setAttribute(key: string, value: unknown): this {
    return this.setAttributes({ [key]: value });
  }

  setAttributes(attributes: Json): this {
    this.#given = { ...this.#given, ...attributes };
    return this;
  }

  addEvent(name: string): this {
    if (name === 'ai.stream.firstChunk') this.call?.chunk();
    return this;
  }

  addLink(): this {
    return this;
  }

  addLinks(): this {
    return this;
  }

  updateName(): this {
    return this;
  }

  setStatus({ code }: { code?: number }): this {
    if (code === 2) this.#failure ??= new Error('AI SDK operation failed');
    return this;
  }

  recordException(error: unknown): void {
    this.#failure = error;
  }

  end(): void {
    const { call } = this;
    if (call === undefined) return;
    const given = this.#given;
    const isTool = this.name === 'ai.toolCall';
    if (isTool && call.recording.outputs) {
      call.span?.setAttribute(
        'gen_ai.tool.call.result',
        encodeContent(decoded(given['ai.toolCall.result'])),
      );
    }
    const read = (): Answer => (isTool ? {} : answerOf(given, this.name.includes('.do')));
    if (this.#failure === undefined) call.finish(read);
    else call.fail(this.#failure, read);
  }
}

type Run = (span: TracedCall) => unknown;

export interface VercelTracer {
  startSpan(name: string, options?: { attributes?: Json }): TracedCall;
  startActiveSpan(name: string, ...rest: unknown[]): unknown;
}

export function createVercelTracer(options: GenAiOptions): VercelTracer {
  const open = (client: Client | undefined, name: string, given: Json): TracedCall => {
    const described = canTrace(client) ? callOf(name, given) : undefined;
    const call =
      described === undefined ? undefined : openModelSpan(client as Client, described, options);
    return new TracedCall(name, call, given);
  };
  return {
    startSpan: (name, { attributes = {} } = {}) => open(currentClient(), name, attributes),
    startActiveSpan(name, ...rest) {
      const run = rest.at(-1) as Run;
      const client = currentClient();
      const traced = open(client, name, objectOf(objectOf(rest[0])['attributes']));
      const span = traced.call?.span;
      return client === undefined || span === undefined
        ? run(traced)
        : inside(client, span, () => run(traced));
    },
  };
}
