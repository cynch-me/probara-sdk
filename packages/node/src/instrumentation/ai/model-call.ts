import { AsyncLocalStorage } from 'node:async_hooks';
import {
  RecordingSpan,
  getActiveSpan,
  isTracingEnabled,
  startInactiveSpan,
  startSpanManual,
  withActiveSpan,
  type Attributes,
  type Client,
} from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { attempt } from '../lifecycle.js';
import { encodeContent, encodeMessages } from './content.js';
import { conversationOf, type Part } from './messages.js';
import { numberOf, objectOf, stringOf, type Json } from './values.js';

export type RecordContent = boolean | ((call: { operation: string; model?: string }) => boolean);

export interface GenAiOptions {
  recordInputs?: RecordContent | undefined;
  recordOutputs?: RecordContent | undefined;
}

export interface Recording {
  inputs: boolean;
  outputs: boolean;
}

export interface ModelCall {
  operation: string;
  origin: string;
  provider?: string | undefined;
  model?: string | undefined;
  target?: string | undefined;
  attributes?: Attributes;
  contents?: () => Attributes;
}

export interface Usage {
  input?: number | undefined;
  output?: number | undefined;
  total?: number | undefined;
  cacheRead?: number | undefined;
  cacheCreation?: number | undefined;
  reasoning?: number | undefined;
}

export interface Answer {
  id?: string | undefined;
  model?: string | undefined;
  finishReasons?: readonly string[];
  usage?: Usage;
  parts?: readonly (readonly Part[])[];
  failed?: string | undefined;
  conversationId?: string | undefined;
  /** What a library that measures its own streams says of them. */
  streaming?: boolean | undefined;
  timeToFirstChunk?: number | undefined;
}

const SETTINGS: readonly (readonly [attribute: string, ...keys: string[]])[] = [
  ['temperature', 'temperature'],
  ['top_p', 'top_p', 'topP'],
  ['top_k', 'top_k', 'topK'],
  [
    'max_tokens',
    'max_completion_tokens',
    'max_output_tokens',
    'max_tokens',
    'maxOutputTokens',
    'maxTokens',
  ],
  ['frequency_penalty', 'frequency_penalty', 'frequencyPenalty'],
  ['presence_penalty', 'presence_penalty', 'presencePenalty'],
  ['seed', 'seed', 'randomSeed'],
  ['stop_sequences', 'stop_sequences', 'stopSequences', 'stop'],
  ['stream', 'stream'],
  ['dimensions', 'dimensions', 'outputDimension', 'outputDimensionality'],
  ['encoding_format', 'encoding_format', 'encodingFormat'],
];

export function settingsOf(given: unknown): Attributes {
  const body = objectOf(given);
  return Object.fromEntries(
    SETTINGS.flatMap(([attribute, ...keys]) => {
      const value = keys.map((key) => body[key]).find((found) => found != null);
      const isSimple = ['string', 'number', 'boolean'].includes(typeof value);
      if (!isSimple && !Array.isArray(value)) return [];
      return [
        [
          `gen_ai.request.${attribute}`,
          Array.isArray(value) ? JSON.stringify(value) : (value as string | number | boolean),
        ],
      ];
    }),
  );
}

export function inputAttributes(input: unknown, system?: unknown, tools?: unknown): Attributes {
  const conversation = conversationOf(input, system);
  return {
    'gen_ai.input.messages': encodeMessages(conversation.messages),
    'gen_ai.system_instructions':
      conversation.system.length === 0 ? undefined : encodeContent(conversation.system),
    'gen_ai.tool.definitions':
      tools === undefined || tools === null ? undefined : encodeContent(tools),
  };
}

const NOT_INFERENCE: ReadonlySet<unknown> = new Set([
  'gen_ai.invoke_agent',
  'gen_ai.execute_tool',
  'gen_ai.create_agent',
  'gen_ai.handoff',
]);

export function isInsideModelCall(): boolean {
  const active = getActiveSpan();
  const op = active instanceof RecordingSpan ? active.attributes['sentry.op'] : undefined;
  return typeof op === 'string' && op.startsWith('gen_ai.') && !NOT_INFERENCE.has(op);
}

export function canTrace(client: Client | undefined): client is Client {
  return (
    client !== undefined &&
    currentClient() === client &&
    isTracingEnabled(client.telemetry.options) &&
    !client.scope.isTracingSuppressed()
  );
}

const recordingAbove = new AsyncLocalStorage<GenAiOptions>();

/** Runs `run` with what a library decides for the calls to a model that another one makes for it. */
export function withRecording<T>(options: GenAiOptions, run: () => T): T {
  return recordingAbove.run(options, run);
}

export function recordingOf(
  options: GenAiOptions,
  fallback: Recording,
  call: { operation: string; model?: string },
): Recording {
  const decide = (choice: RecordContent | undefined, otherwise: boolean): boolean =>
    typeof choice === 'function' ? attempt(() => choice(call)) === true : (choice ?? otherwise);
  const above = recordingAbove.getStore();
  return {
    inputs: decide(above?.recordInputs ?? options.recordInputs, fallback.inputs),
    outputs: decide(above?.recordOutputs ?? options.recordOutputs, fallback.outputs),
  };
}

const ABORTED = /abort/i;

export function errorType(error: unknown): string {
  const { name, constructor } = objectOf(error);
  const own = stringOf(name);
  if (own !== undefined && own !== 'Error') return own;
  return stringOf((constructor as { name?: unknown } | undefined)?.name) ?? 'Error';
}

export function isAbort(error: unknown): boolean {
  return ABORTED.test(errorType(error)) || objectOf(error)['code'] === 'ABORT_ERR';
}

export class ModelSpan {
  #firstChunk: number | undefined;
  readonly #now: () => number;

  constructor(
    client: Client,
    readonly span: RecordingSpan | undefined,
    readonly recording: Recording,
  ) {
    this.#now = () => client.telemetry.timestamp();
  }

  get isOpen(): boolean {
    return this.span?.isRecording() === true;
  }

  chunk(): void {
    this.#firstChunk ??= this.#now();
  }

  finish(read?: () => Answer): void {
    this.#close(read);
  }

  cancel(read?: () => Answer): void {
    this.#close(read, 'cancelled');
  }

  fail(error: unknown, read?: () => Answer): void {
    const { status, statusCode, $metadata } = objectOf(error);
    const httpStatus = status ?? statusCode ?? objectOf($metadata)['httpStatusCode'];
    this.span?.setAttributes({
      'error.type': errorType(error),
      'http.response.status_code': numberOf(httpStatus),
    });
    this.#close(read, isAbort(error) ? 'cancelled' : 'internal_error');
  }

  #close(read: (() => Answer) | undefined, status?: 'cancelled' | 'internal_error'): void {
    const { span } = this;
    if (span?.isRecording() !== true) return;
    const answer = read === undefined ? undefined : attempt(read);
    if (answer !== undefined) this.#describe(span, answer);
    if (status !== undefined) span.setStatus({ code: 2, message: status });
    span.end();
  }

  #describe(span: RecordingSpan, answer: Answer): void {
    const { usage = {}, finishReasons = [], parts = [] } = answer;
    const { input, output } = usage;
    const isCounted = input !== undefined || output !== undefined;
    const first = this.#firstChunk;
    span.setAttributes({
      'gen_ai.response.id': answer.id,
      'gen_ai.response.model': answer.model,
      ...(answer.conversationId === undefined
        ? {}
        : { 'gen_ai.conversation.id': answer.conversationId }),
      'gen_ai.response.finish_reasons':
        finishReasons.length === 0 ? undefined : JSON.stringify(finishReasons),
      'gen_ai.response.streaming': first === undefined ? answer.streaming : true,
      'gen_ai.response.time_to_first_chunk':
        first === undefined ? answer.timeToFirstChunk : first - span.start,
      'gen_ai.usage.input_tokens': input,
      'gen_ai.usage.output_tokens': output,
      'gen_ai.usage.total_tokens':
        usage.total ?? (isCounted ? (input ?? 0) + (output ?? 0) : undefined),
      'gen_ai.usage.cache_read.input_tokens': usage.cacheRead,
      'gen_ai.usage.cache_creation.input_tokens': usage.cacheCreation,
      'gen_ai.usage.reasoning.output_tokens': usage.reasoning,
    });
    if (this.recording.outputs && parts.some((choice) => choice.length > 0)) {
      const messages = parts.map((choice, index) => {
        const reason = finishReasons[index];
        return {
          role: 'assistant',
          parts: choice,
          ...(reason === undefined ? {} : { finish_reason: reason }),
        };
      });
      span.setAttribute('gen_ai.output.messages', encodeMessages(messages));
    }
    if (answer.failed !== undefined) {
      span
        .setAttribute('error.type', answer.failed)
        .setStatus({ code: 2, message: 'internal_error' });
    }
  }
}

/** Runs `run` with the span of `call` as the active one. */
export function inside<T>(call: ModelSpan, run: () => T): T {
  return call.span === undefined ? run() : withActiveSpan(call.span, run);
}

function describe(client: Client, call: ModelCall, options: GenAiOptions) {
  const { operation, origin, provider, model } = call;
  const target = call.target ?? model;
  const recording = recordingOf(options, client.telemetry.dataCollection.genAI, {
    operation,
    ...(model === undefined ? {} : { model }),
  });
  return {
    recording,
    span: {
      name: target === undefined || target === '' ? operation : `${operation} ${target}`,
      op: `gen_ai.${operation}`,
      attributes: {
        'sentry.origin': origin,
        'gen_ai.operation.name': operation,
        'gen_ai.provider.name': provider,
        'gen_ai.request.model': model,
        ...call.attributes,
        ...(recording.inputs && call.contents !== undefined ? attempt(call.contents) : {}),
      } satisfies Attributes,
    },
  };
}

export function openModelSpan(client: Client, call: ModelCall, options: GenAiOptions): ModelSpan {
  const { recording, span: described } = describe(client, call, options);
  const span = startInactiveSpan(described);
  return new ModelSpan(client, span instanceof RecordingSpan ? span : undefined, recording);
}

export function traceModelCall<T>(
  client: Client,
  call: ModelCall,
  options: GenAiOptions,
  run: () => T,
): { call: ModelSpan; result: T } {
  const { recording, span: described } = describe(client, call, options);
  return startSpanManual(described, (span) => {
    const open = new ModelSpan(client, span instanceof RecordingSpan ? span : undefined, recording);
    try {
      return { call: open, result: run() };
    } catch (error) {
      open.fail(error);
      throw error;
    }
  });
}

export function observe<T>(
  promise: T,
  succeeded: (value: unknown) => void,
  failed: (error: unknown) => void,
): T {
  (promise as PromiseLike<unknown>).then(
    (value) =>
      attempt(() => {
        succeeded(value);
      }),
    (error: unknown) =>
      attempt(() => {
        failed(error);
      }),
  );
  return promise;
}

export function usageOf(given: unknown): Usage {
  const usage: Json = objectOf(given);
  const input = objectOf(
    usage['prompt_tokens_details'] ??
      usage['input_tokens_details'] ??
      usage['promptTokensDetails'] ??
      usage['input_token_details'],
  );
  const output = objectOf(
    usage['completion_tokens_details'] ??
      usage['output_tokens_details'] ??
      usage['completionTokensDetails'] ??
      usage['output_token_details'],
  );
  return {
    input: numberOf(usage['prompt_tokens'] ?? usage['input_tokens'] ?? usage['promptTokens']),
    output: numberOf(
      usage['completion_tokens'] ?? usage['output_tokens'] ?? usage['completionTokens'],
    ),
    total: numberOf(usage['total_tokens'] ?? usage['totalTokens']),
    cacheRead: numberOf(input['cached_tokens'] ?? input['cachedTokens'] ?? input['cache_read']),
    cacheCreation: numberOf(
      input['cache_creation'] ?? input['cache_write_tokens'] ?? input['cacheWriteTokens'],
    ),
    reasoning: numberOf(
      output['reasoning_tokens'] ?? output['reasoning'] ?? output['reasoningTokens'],
    ),
  };
}
