import { AsyncLocalStorage } from 'node:async_hooks';
import type { Client, Integration } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { stopAll } from '../calls.js';
import { attempt, instrumentation } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import { agentCall, finishTool, settled, toolCall } from './agents.js';
import { encodeContent } from './content.js';
import { inConversation } from './conversation.js';
import { answerOfDecision, decisionCall } from './decide.js';
import { textPart } from './messages.js';
import {
  canTrace,
  inputAttributes,
  inside,
  isAbort,
  isInsideModelCall,
  openModelSpan,
  settingsOf,
  traceModelCall,
  usageOf,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
  type Usage,
} from './model-call.js';
import { StreamedOutput } from './output.js';
import { replaceMethod } from './provider.js';
import { StreamWatch, followIterable, type AnswerReader } from './streams.js';
import { listOf, numberOf, objectOf, stringOf, type Json } from './values.js';

const ORIGIN = 'auto.ai.tanstack_ai';

interface Run {
  client: Client;
  options: GenAiOptions;
}

const runs = new AsyncLocalStorage<Run>();
let isTraced = false;

/** Runs a function of the library that this module already follows: it is not followed again. */
function callTraced(original: AnyFunction, self: unknown, args: unknown[]): unknown {
  const before = isTraced;
  isTraced = true;
  try {
    return Reflect.apply(original, self, args);
  } finally {
    isTraced = before;
  }
}

const COUNTED = [
  ['input', 'inputTokens'],
  ['output', 'outputTokens'],
  ['total', 'totalTokens'],
  ['cacheRead', 'cachedInputTokens'],
  ['cacheCreation', 'cacheWriteInputTokens'],
  ['reasoning', 'reasoningTokens'],
] as const;

/** The tokens of an event, which lists them by model in one of its two forms. */
function usageOfEvent(usage: unknown, detail: Json): Usage {
  if (!Array.isArray(usage)) return usageOf(usage);
  const total: Usage = {};
  for (const entry of usage) {
    for (const [name, key] of COUNTED) {
      const counted = numberOf(objectOf(entry)[key]);
      if (counted !== undefined) total[name] = (total[name] ?? 0) + counted;
    }
  }
  const { cacheRead, cacheCreation, reasoning } = usageOf(detail['usage']);
  return {
    ...total,
    cacheRead: cacheRead ?? total.cacheRead,
    cacheCreation: cacheCreation ?? total.cacheCreation,
    reasoning: reasoning ?? total.reasoning,
  };
}

/** Reads the events of a run, of one call of a model or of an activity. */
class EventReader implements AnswerReader {
  #output: StreamedOutput;
  #last: Json = {};
  #result: unknown;

  constructor(
    readonly outputs: boolean,
    readonly answerOf: (result: unknown) => Answer = () => ({}),
  ) {
    this.#output = new StreamedOutput(outputs);
  }

  add(given: unknown): void {
    const event = objectOf(given);
    const id = event['toolCallId'];
    switch (event['type']) {
      case 'TEXT_MESSAGE_START':
        this.#output = new StreamedOutput(this.outputs);
        break;
      case 'TEXT_MESSAGE_CONTENT':
        this.#output.text(0, event['delta']);
        break;
      case 'TOOL_CALL_START':
        this.#output.tool(id, { id, name: event['toolCallName'] ?? event['toolName'] }, '');
        break;
      case 'TOOL_CALL_ARGS':
        this.#output.tool(id, { id }, event['delta']);
        break;
      case 'CUSTOM':
        if (event['name'] === 'generation:result') this.#result = event['value'];
        break;
      case 'RUN_FINISHED':
      case 'RUN_ERROR':
        this.#last = event;
        break;
    }
  }

  answer(): Answer {
    const event = this.#last;
    const detail = objectOf(objectOf(event['metadata'])['tanstack']);
    const reason = stringOf(event['finishReason']) ?? stringOf(detail['finishReason']);
    const { code } = objectOf(event['error']);
    return {
      id: stringOf(event['responseId']) ?? stringOf(detail['responseId']),
      model: stringOf(event['model']) ?? stringOf(detail['model']),
      finishReasons: reason === undefined ? [] : [reason],
      usage: usageOfEvent(event['usage'], detail),
      parts: this.#output.parts(),
      ...(this.#result === undefined ? {} : this.answerOf(this.#result)),
      ...(event['type'] === 'RUN_ERROR'
        ? { failed: stringOf(event['code']) ?? stringOf(code) ?? 'Error' }
        : {}),
    };
  }
}

/** Ends its span at one of the last events: who reads them may stop there. */
class EventWatch extends StreamWatch {
  constructor(
    call: ModelSpan,
    reader: AnswerReader,
    readonly last: readonly string[],
  ) {
    super(call, reader);
  }

  override value(event: unknown): void {
    super.value(event);
    if (this.last.includes(String(objectOf(event)['type']))) this.done();
  }
}

const placeOf = (adapter: unknown): { provider: string | undefined; model: string | undefined } => {
  const { provider, name, model } = objectOf(adapter);
  return { provider: stringOf(provider) ?? stringOf(name), model: stringOf(model) };
};

const promptsOf = (given: unknown): unknown[] =>
  listOf(given).map((prompt) => objectOf(prompt)['content'] ?? prompt);

function callModel(original: AnyFunction, self: unknown, args: unknown[]): unknown {
  const pass = (): unknown => Reflect.apply(original, self, args);
  const run = runs.getStore();
  if (run === undefined || !canTrace(run.client) || isInsideModelCall()) return pass();
  const given = objectOf(args[0]);
  const asked = objectOf(given['chatOptions'] ?? given);
  const { provider, model } = placeOf(self);
  const described: ModelCall = {
    operation: 'chat',
    origin: ORIGIN,
    provider,
    model: stringOf(asked['model']) ?? model,
    attributes: settingsOf(asked['modelOptions']),
    contents() {
      const tools = listOf(asked['tools']).map((tool) => {
        const { name, description, inputSchema } = objectOf(tool);
        return { name, description, parameters: inputSchema };
      });
      return inputAttributes(
        asked['messages'],
        promptsOf(asked['systemPrompts']),
        tools.length === 0 ? undefined : tools,
      );
    },
  };
  const call = openModelSpan(run.client, described, run.options);
  const within = <T>(work: () => T): T => inside(call, work);
  let result: unknown;
  try {
    result = within(pass);
  } catch (error) {
    call.fail(error);
    throw error;
  }
  const reader = new EventReader(call.recording.outputs);
  const watch = new EventWatch(call, reader, ['RUN_FINISHED', 'RUN_ERROR']);
  if (followIterable(result, watch, within)) return result;
  return settled(call, result, (value) => {
    const { rawText, usage, responseId, model: answered } = objectOf(value);
    call.finish(() => ({
      id: stringOf(responseId),
      model: stringOf(answered),
      usage: usageOf(usage),
      parts: [[textPart(String(rawText))]],
    }));
  });
}

function callTool(tool: Json, original: AnyFunction, self: unknown, args: unknown[]): unknown {
  const pass = (): unknown => Reflect.apply(original, self, args);
  const run = runs.getStore();
  if (run === undefined || !canTrace(run.client)) return pass();
  const { toolCallId, abortSignal } = objectOf(args[1]);
  const described = toolCall(ORIGIN, {
    name: String(tool['name']),
    description: stringOf(tool['description']),
    id: stringOf(toolCallId),
    input: args[0],
  });
  const failed = (error: unknown): void => {
    const isStopped = isAbort(error) || objectOf(abortSignal)['aborted'] === true;
    if (isStopped) return;
    run.client.captureException(error, { mechanism: { type: ORIGIN, handled: false } });
  };
  const { call, result } = traceModelCall(run.client, described, run.options, () => {
    try {
      const made = pass();
      return made instanceof Promise
        ? made.catch((error: unknown) => {
            attempt(() => {
              failed(error);
            });
            throw error;
          })
        : made;
    } catch (error) {
      attempt(() => {
        failed(error);
      });
      throw error;
    }
  });
  return settled(call, result, (value) => {
    finishTool(call, value);
  });
}

/** The last middleware of a run, which sees the tools that the others added. */
const followsTools = {
  name: 'probara',
  onConfig(_context: unknown, config: unknown): void {
    for (const tool of listOf(objectOf(config)['tools'])) {
      attempt(() => {
        replaceMethod(tool, 'execute', (original, self, args) =>
          callTool(objectOf(tool), original, self, args),
        );
      });
    }
  },
};

type Follow = (
  run: Run,
  given: Json,
  original: AnyFunction,
  self: unknown,
  args: unknown[],
) => unknown;

function follow(
  run: Run,
  given: Json,
  described: ModelCall,
  call: () => unknown,
  watchOf: (span: ModelSpan) => StreamWatch,
  answerOf: (value: unknown) => Answer,
): unknown {
  const span = openModelSpan(run.client, described, run.options);
  const conversation = stringOf(given['threadId']);
  const within = <T>(work: () => T): T =>
    runs.run(run, () => inConversation(conversation, () => inside(span, work)));
  let result: unknown;
  try {
    result = within(call);
  } catch (error) {
    span.fail(error);
    throw error;
  }
  if (followIterable(result, watchOf(span), within)) return result;
  return settled(span, result, (value) => {
    span.finish(() => answerOf(value));
  });
}

const followChat: Follow = (run, given, original, self, args) => {
  const { adapter, threadId, middleware = [] } = given;
  for (const name of ['chatStream', 'structuredOutputStream', 'structuredOutput']) {
    attempt(() => {
      replaceMethod(adapter, name, callModel);
    });
  }
  const changed = Array.isArray(middleware)
    ? [{ ...given, middleware: [...(middleware as unknown[]), followsTools] }, ...args.slice(1)]
    : args;
  const agent: ModelCall = {
    ...agentCall(
      ORIGIN,
      stringOf(given['subagentName']),
      { 'gen_ai.conversation.id': stringOf(threadId) },
      () => inputAttributes(given['messages'], promptsOf(given['systemPrompts'])),
    ),
    ...placeOf(adapter),
  };
  return follow(
    run,
    given,
    agent,
    () => callTraced(original, self, changed),
    (span) => new EventWatch(span, new EventReader(span.recording.outputs), ['RUN_ERROR']),
    (value) => {
      const { text, chunks } = objectOf(value);
      const said = Array.isArray(chunks) ? text : value;
      return { parts: [[textPart(encodeContent(said) ?? '')]] };
    },
  );
};

/** The answer of an activity: its text, when it is one, and never the media it made. */
function answerOfActivity(value: unknown): Answer {
  const { id, model, usage, summary, text } = objectOf(value);
  const said = stringOf(summary) ?? stringOf(text);
  return {
    id: stringOf(id),
    model: stringOf(model),
    usage: usageOf(usage),
    parts: said === undefined ? [] : [[textPart(said)]],
  };
}

function followActivity(
  describe: (given: Json) => ModelCall,
  answerOf: (value: unknown) => Answer = answerOfActivity,
): Follow {
  return (run, given, original, self, args) => {
    const call = (): unknown => callTraced(original, self, args);
    if (isInsideModelCall()) return call();
    return follow(
      run,
      given,
      describe(given),
      call,
      (span) =>
        new EventWatch(span, new EventReader(span.recording.outputs, answerOf), ['RUN_ERROR']),
      answerOf,
    );
  };
}

function activity(operation: string, input: (given: Json) => unknown): Follow {
  return followActivity((given) => ({
    operation,
    origin: ORIGIN,
    ...placeOf(given['adapter']),
    attributes: {
      'gen_ai.conversation.id': stringOf(given['threadId']),
      ...settingsOf(given['modelOptions']),
      ...settingsOf({ dimensions: given['dimensions'] }),
    },
    contents: () => inputAttributes(input(given)),
  }));
}

const generated = (input: (given: Json) => unknown): Follow => activity('generate_content', input);

const FOLLOWED: Readonly<Record<string, Follow>> = {
  chat: followChat,
  embed: activity('embeddings', ({ input }) => input),
  decide: followActivity(
    ({ adapter, state, questions }) => {
      const { provider = 'unknown', model } = placeOf(adapter);
      return decisionCall({ provider, origin: ORIGIN }, model, encodeContent(state), questions);
    },
    (value) => {
      const { meta, ...answers } = objectOf(value);
      return answerOfDecision({ ...objectOf(meta), answers });
    },
  ),
  summarize: generated(({ text }) => text),
  generateImage: generated(({ prompt }) => prompt),
  generateSpeech: generated(({ text, turns }) =>
    text === undefined ? encodeContent(turns) : text,
  ),
  generateTranscription: generated(({ prompt }) => prompt),
  generateAudio: generated(({ prompt }) => prompt),
};

function callFollowed(
  client: Client | undefined,
  options: GenAiOptions,
  followed: Follow,
  original: AnyFunction,
  self: unknown,
  args: unknown[],
): unknown {
  const [given] = args;
  return isTraced || !canTrace(client) || typeof given !== 'object' || given === null
    ? Reflect.apply(original, self, args)
    : followed({ client, options }, given as Json, original, self, args);
}

export function tanStackAiIntegration(options: GenAiOptions = {}): Integration {
  return instrumentation('TanStackAI', (client) =>
    stopAll(
      Object.entries(FOLLOWED).map(([name, followed]) =>
        onCall(`tanstack.${name}`, (original, self, args) =>
          callFollowed(client, options, followed, original, self, args),
        ),
      ),
    ),
  );
}

/**
 * The functions of `@tanstack/ai` that call a model, instrumented: for an app that bundles the
 * library, which then loads without the register entry.
 *
 * @example
 * export const { chat, embed } = Probara.instrumentTanStackAi({ chat, embed });
 */
export function instrumentTanStackAi<T extends object>(
  functions: T,
  options: GenAiOptions = {},
): T {
  const changed = Object.entries(FOLLOWED).flatMap(([name, followed]) => {
    const original = (functions as Record<string, unknown>)[name];
    if (typeof original !== 'function') return [];
    const traced = function (this: unknown, ...args: unknown[]): unknown {
      return callFollowed(currentClient(), options, followed, original as AnyFunction, this, args);
    };
    return [[name, traced]];
  });
  return { ...functions, ...(Object.fromEntries(changed) as Partial<T>) };
}
