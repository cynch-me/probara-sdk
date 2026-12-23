/**
 * The models of Amazon Bedrock, asked with `Converse` or with `InvokeModel`, whose body is the one
 * of each family of models.
 */
import type { Attributes } from '@probara/error-core';
import { attempt } from '../lifecycle.js';
import { answerOf as answerOfClaude, readMessage as readClaude } from './anthropic.js';
import { partsOf } from './messages.js';
import {
  inputAttributes,
  settingsOf,
  usageOf,
  type Answer,
  type ModelCall,
  type ModelSpan,
  type Usage,
} from './model-call.js';
import { StreamedOutput } from './output.js';
import { StreamWatch, followIterable, type AnswerReader } from './streams.js';
import { listOf, numberOf, objectOf, stringOf, type Json } from './values.js';

const OPERATIONS: Readonly<Record<string, string | undefined>> = {
  Converse: 'chat',
  ConverseStream: 'chat',
  InvokeModel: 'generate_content',
  InvokeModelWithResponseStream: 'generate_content',
};

const MEDIA = ['image', 'video', 'audio', 'document'];

/** The blocks of `Converse` name their kind by the property they are in; other blocks stay as they are. */
function blocksOf(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.flatMap((raw): unknown => {
    const block = objectOf(raw);
    const { type, text, toolUse, toolResult, reasoningContent, guardContent, citationsContent } =
      block;
    if (type !== undefined) return [block];
    if (typeof text === 'string') return [{ type: 'text', text }];
    if (toolUse !== undefined) {
      const { toolUseId, name, input } = objectOf(toolUse);
      return [{ type: 'tool_use', id: toolUseId, name, input }];
    }
    if (toolResult !== undefined) {
      const { toolUseId, content: result } = objectOf(toolResult);
      return [{ type: 'tool_result', tool_use_id: toolUseId, content: result }];
    }
    if (reasoningContent !== undefined) {
      const thinking = objectOf(objectOf(reasoningContent)['reasoningText'])['text'];
      return thinking === undefined ? [] : [{ type: 'thinking', thinking }];
    }
    if (guardContent !== undefined) {
      const guarded = objectOf(objectOf(guardContent)['text']);
      return blocksOf([guarded['text'] === undefined ? guardContent : { text: guarded['text'] }]);
    }
    if (citationsContent !== undefined) return blocksOf(objectOf(citationsContent)['content']);
    const media = MEDIA.find((kind) => block[kind] !== undefined);
    return media === undefined ? [] : [{ type: media, ...objectOf(block[media]) }];
  });
}

function conversation(body: Json): Attributes {
  const messages = listOf(body['messages']).map((raw) => {
    const message = objectOf(raw);
    return { ...message, content: blocksOf(message['content']) };
  });
  const tools = listOf(objectOf(body['toolConfig'])['tools']).flatMap(
    (tool) => objectOf(tool)['toolSpec'] ?? [],
  );
  return inputAttributes(
    messages,
    blocksOf(body['system']),
    tools.length > 0 ? tools : body['tools'],
  );
}

const promptOf = (body: Json): unknown =>
  body['prompt'] ?? body['inputText'] ?? body['message'] ?? body['texts'];

const contentsOf = (body: Json): Attributes =>
  body['messages'] === undefined ? inputAttributes(promptOf(body)) : conversation(body);

/** The settings of any family, under the names that `settingsOf` reads. */
function settings(body: Json): Attributes {
  const given = {
    ...body,
    ...objectOf(body['textGenerationConfig']),
    ...objectOf(body['inferenceConfig']),
  };
  const { maxTokenCount, max_new_tokens, max_gen_len, maxTokens, max_tokens, p, k } = given;
  return settingsOf({
    ...given,
    max_tokens: max_tokens ?? maxTokens ?? maxTokenCount ?? max_new_tokens ?? max_gen_len,
    top_p: given['top_p'] ?? given['topP'] ?? p,
    top_k: given['top_k'] ?? given['topK'] ?? k,
    stream: undefined,
  });
}

function jsonOf(bytes: unknown): Json {
  return objectOf(
    attempt((): unknown => {
      const text =
        typeof bytes === 'string'
          ? bytes
          : new TextDecoder().decode(bytes as Uint8Array<ArrayBuffer>);
      return JSON.parse(text);
    }),
  );
}

export interface BedrockCall {
  call: ModelCall;
  /** Ends the span with what the command answered, once its stream was read when it has one. */
  settle: (span: ModelSpan, output: unknown, signal: unknown) => void;
}

function usageOfConverse(given: unknown): Usage {
  const usage = objectOf(given);
  const fresh = numberOf(usage['inputTokens']);
  const cacheRead = numberOf(usage['cacheReadInputTokens']);
  const cacheCreation = numberOf(usage['cacheWriteInputTokens']);
  return {
    input: fresh === undefined ? undefined : fresh + (cacheRead ?? 0) + (cacheCreation ?? 0),
    output: numberOf(usage['outputTokens']),
    cacheRead,
    cacheCreation,
  };
}

const reasons = (reason: unknown): string[] => (typeof reason === 'string' ? [reason] : []);

function answerOfConverse(output: Json): Answer {
  const message = objectOf(objectOf(output['output'])['message']);
  return {
    finishReasons: reasons(output['stopReason']),
    usage: usageOfConverse(output['usage']),
    parts: [partsOf(blocksOf(message['content']))],
  };
}

/** The events of `ConverseStream`, which are the chunks of Amazon Nova too. */
function readConverse(outputs: boolean): AnswerReader {
  const output = new StreamedOutput(outputs);
  let reason: unknown;
  let usage: unknown;
  return {
    add(given) {
      const { contentBlockStart, contentBlockDelta, messageStop, metadata } = objectOf(given);
      const started = objectOf(contentBlockStart);
      const { toolUseId, name } = objectOf(objectOf(started['start'])['toolUse']);
      if (name !== undefined)
        output.tool(started['contentBlockIndex'], { id: toolUseId, name }, '');
      const { contentBlockIndex: index, delta } = objectOf(contentBlockDelta);
      const { text, toolUse } = objectOf(delta);
      output.text(0, text);
      if (toolUse !== undefined) output.tool(index, {}, objectOf(toolUse)['input']);
      reason = objectOf(messageStop)['stopReason'] ?? reason;
      usage = objectOf(metadata)['usage'] ?? usage;
    },
    answer: () => ({
      finishReasons: reasons(reason),
      usage: usageOfConverse(usage),
      parts: output.parts(),
    }),
  };
}

/** The first result of the families that answer with a list of them. */
const firstOf = (body: Json): Json =>
  objectOf(
    [body['results'], body['generations'], body['outputs'], body['choices']]
      .map((results) => listOf(results)[0])
      .find((result) => result !== undefined),
  );

function textOf(body: Json): string | undefined {
  const first = firstOf(body);
  const said = objectOf(first['message'] ?? first['delta'])['content'];
  return [
    body['outputText'],
    body['generation'],
    body['text'],
    first['outputText'],
    first['text'],
    said,
  ]
    .map(stringOf)
    .find((text) => text !== undefined);
}

function reasonOf(body: Json): unknown {
  const first = firstOf(body);
  return (
    body['stop_reason'] ??
    body['finish_reason'] ??
    first['completionReason'] ??
    first['finish_reason'] ??
    first['stop_reason']
  );
}

/** What Bedrock counts of a stream by itself, for every family. */
function measured(body: Json): Usage {
  const metrics = objectOf(body['amazon-bedrock-invocationMetrics']);
  return {
    input: numberOf(metrics['inputTokenCount']),
    output: numberOf(metrics['outputTokenCount']),
  };
}

function usageOfText(body: Json): Usage {
  const said = usageOf(body['usage']);
  const own = measured(body);
  return {
    ...said,
    input:
      said.input ??
      own.input ??
      numberOf(body['prompt_token_count'] ?? body['inputTextTokenCount']),
    output:
      said.output ??
      own.output ??
      numberOf(body['generation_token_count'] ?? firstOf(body)['tokenCount']),
  };
}

/** Bedrock prices by six characters a token the models that do not tell their tokens. */
const estimate = (text: unknown): number | undefined =>
  typeof text === 'string' ? Math.ceil(text.length / 6) : undefined;

function answerOfText(body: Json, request: Json): Answer {
  const text = textOf(body);
  const { input, output, ...usage } = usageOfText(body);
  const isUncounted = input === undefined && output === undefined;
  return {
    finishReasons: reasons(reasonOf(body)),
    usage: {
      ...usage,
      input: isUncounted ? estimate(promptOf(request)) : input,
      output: isUncounted ? estimate(text) : output,
    },
    parts: text === undefined ? [] : [partsOf(text)],
  };
}

function readText(outputs: boolean): AnswerReader {
  const output = new StreamedOutput(outputs);
  let reason: unknown;
  let usage: Usage = {};
  return {
    add(given) {
      const chunk = objectOf(given);
      output.text(0, textOf(chunk));
      reason = reasonOf(chunk) ?? reason;
      const { input, output: said } = usageOfText(chunk);
      if (input !== undefined || said !== undefined) {
        usage = { input: input ?? usage.input, output: said ?? usage.output };
      }
    },
    answer: () => ({ finishReasons: reasons(reason), usage, parts: output.parts() }),
  };
}

function answerOfInvoke(output: Json, request: Json): Answer {
  const body = jsonOf(output['body']);
  if (body['output'] !== undefined) return answerOfConverse(body);
  return Array.isArray(body['content']) ? answerOfClaude(body) : answerOfText(body, request);
}

const CONVERSE_EVENT = /^(?:message|contentBlock)[A-Z]|^metadata$/;

function readerOf(event: Json, outputs: boolean): AnswerReader {
  if (typeof event['type'] === 'string') return readClaude(outputs);
  const isConverse = Object.keys(event).some((key) => CONVERSE_EVENT.test(key));
  return isConverse ? readConverse(outputs) : readText(outputs);
}

/** The chunks of `InvokeModelWithResponseStream`, read as the first one tells. */
function readInvoke(outputs: boolean): AnswerReader {
  let reader: AnswerReader | undefined;
  return {
    add(given) {
      const event = jsonOf(objectOf(objectOf(given)['chunk'])['bytes']);
      reader ??= readerOf(event, outputs);
      reader.add(event);
    },
    answer: () => reader?.answer() ?? {},
  };
}

/** How the command `method` is recorded; nothing for one that asks no model. */
export function bedrockCall(method: string, input: Json): BedrockCall | undefined {
  const operation = OPERATIONS[method];
  if (operation === undefined) return undefined;
  const isConverse = operation === 'chat';
  const model = stringOf(input['modelId']);
  const request = isConverse ? input : jsonOf(input['body']);
  return {
    call: {
      operation: !isConverse && model?.includes('embed') === true ? 'embeddings' : operation,
      origin: 'auto.ai.aws_bedrock',
      provider: 'aws.bedrock',
      model,
      attributes: settings(request),
      contents: () => contentsOf(request),
    },
    settle(span, given, signal) {
      const output = objectOf(given);
      const stream = isConverse ? output['stream'] : output['body'];
      if (method.endsWith('Stream') && stream !== undefined) {
        const read = isConverse ? readConverse : readInvoke;
        const watch = new StreamWatch(span, read(span.recording.outputs));
        if (signal instanceof AbortSignal) watch.stopWith(signal);
        if (followIterable(stream, watch, (run) => run())) return;
      }
      span.finish(() => (isConverse ? answerOfConverse(output) : answerOfInvoke(output, request)));
    },
  };
}
