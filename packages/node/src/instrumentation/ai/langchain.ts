import type { Client, Integration, Scope } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { stopAll } from '../calls.js';
import { attempt, instrumentation } from '../lifecycle.js';
import { onCall } from '../load.js';
import { observe } from '../promises.js';
import { finishTool, settled, toolCall } from './agents.js';
import { encodeContent } from './content.js';
import { answerOfDecision, decisionCall } from './decide.js';
import { messageOf } from './messages.js';
import {
  canTrace,
  inputAttributes,
  isInsideModelCall,
  openModelSpan,
  settingsOf,
  traceModelCall,
  usageOf,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
} from './model-call.js';
import { replaceMethod } from './provider.js';
import { listOf, methodOf, objectOf, stringOf, type Json } from './values.js';

const ORIGIN = 'auto.ai.langchain';
const HANDLER_NAME = 'probara_callback_handler';

interface Work {
  scope: Scope;
  open: Set<ModelSpan>;
}

const works = new WeakMap<Scope, Work>();

function startWork(client: Client): Work {
  const work: Work = { scope: client.telemetry.scopes.forkThrough(), open: new Set() };
  works.set(work.scope, work);
  return work;
}

function follow(client: Client, call: ModelSpan): void {
  const work = works.get(client.scope);
  if (work === undefined || call.span === undefined) return;
  work.open.add(call);
  work.scope.setActiveSpan(call.span);
}

function answerOf(given: unknown): Answer {
  const output = objectOf(given);
  const generations = listOf(listOf(output['generations'])[0]).map(objectOf);
  const messages = generations.map((generation) => objectOf(generation['message']));
  const [message = {}] = messages;
  const details = objectOf(message['response_metadata']);
  const reasons = generations.flatMap((generation, index) => {
    const own = objectOf(messages[index]?.['response_metadata']);
    const info = objectOf(generation['generationInfo']);
    return (
      stringOf(own['finish_reason']) ??
      stringOf(own['stop_reason']) ??
      stringOf(info['finish_reason']) ??
      []
    );
  });
  return {
    id: stringOf(message['id']),
    model: stringOf(details['model_name']) ?? stringOf(details['model']),
    finishReasons: reasons,
    usage: usageOf(message['usage_metadata'] ?? objectOf(output['llmOutput'])['tokenUsage']),
    parts: generations.map((generation, index) =>
      generation['message'] === undefined
        ? messageOf(generation['text']).parts
        : messageOf(messages[index]).parts,
    ),
  };
}

function modelOf(
  operation: string,
  prompts: unknown,
  extra: unknown,
  metadata: unknown,
): ModelCall {
  const settings = objectOf(objectOf(extra)['invocation_params']);
  const known = objectOf(metadata);
  return {
    operation,
    origin: ORIGIN,
    provider: stringOf(known['ls_provider']),
    model:
      stringOf(known['ls_model_name']) ??
      stringOf(settings['model']) ??
      stringOf(settings['model_name']),
    attributes: settingsOf(settings),
    contents: () => inputAttributes(prompts, undefined, settings['tools']),
  };
}

type Run = (...args: unknown[]) => void;

export interface LangChainCallbackHandler {
  name: string;
  awaitHandlers: boolean;
  raiseError: boolean;
  ignoreLLM: boolean;
  ignoreChain: boolean;
  ignoreAgent: boolean;
  ignoreRetriever: boolean;
  ignoreCustomEvent: boolean;
  copy(): LangChainCallbackHandler;
  handleChatModelStart: Run;
  handleLLMStart: Run;
  handleLLMNewToken: Run;
  handleLLMEnd: Run;
  handleLLMError: Run;
  handleToolStart: Run;
  handleToolEnd: Run;
  handleToolError: Run;
}

function nameOfTool(tool: unknown, runName: unknown): string {
  const { name, id } = objectOf(tool);
  return stringOf(runName) ?? stringOf(name) ?? stringOf(listOf(id).at(-1)) ?? 'tool';
}

function inputOfTool(input: unknown): unknown {
  return attempt(() => JSON.parse(String(input)) as unknown) ?? input;
}

export function createLangChainCallbackHandler(
  options: GenAiOptions = {},
): LangChainCallbackHandler {
  const calls = new Map<unknown, ModelSpan>();
  const start = (runId: unknown, describe: () => ModelCall): void => {
    const client = currentClient();
    if (!canTrace(client) || isInsideModelCall()) return;
    const call = openModelSpan(client, describe(), options);
    if (call.span === undefined) return;
    calls.set(runId, call);
    follow(client, call);
  };
  const end = (runId: unknown, finish: (call: ModelSpan) => void): void => {
    const call = calls.get(runId);
    calls.delete(runId);
    if (call !== undefined) finish(call);
  };
  const fail: Run = (error, runId) => {
    end(runId, (call) => {
      call.fail(error);
    });
  };
  const handler: LangChainCallbackHandler = {
    name: HANDLER_NAME,
    awaitHandlers: true,
    raiseError: false,
    ignoreLLM: false,
    ignoreChain: true,
    ignoreAgent: false,
    ignoreRetriever: true,
    ignoreCustomEvent: true,
    copy: () => handler,
    handleChatModelStart(_model, messages, runId, _parent, extra, _tags, metadata) {
      start(runId, () => modelOf('chat', listOf(messages)[0], extra, metadata));
    },
    handleLLMStart(_model, prompts, runId, _parent, extra, _tags, metadata) {
      start(runId, () => modelOf('text_completion', prompts, extra, metadata));
    },
    handleLLMNewToken(_token, _index, runId) {
      calls.get(runId)?.chunk();
    },
    handleLLMEnd(output, runId) {
      end(runId, (call) => {
        call.finish(() => answerOf(output));
      });
    },
    handleLLMError: fail,
    handleToolStart(tool, input, runId, _parent, _tags, _metadata, runName, callId) {
      start(runId, () =>
        toolCall(ORIGIN, {
          name: nameOfTool(tool, runName),
          id: stringOf(callId),
          input: inputOfTool(input),
        }),
      );
    },
    handleToolEnd(output, runId) {
      end(runId, (call) => {
        const kind = methodOf(output, 'getType') ?? methodOf(output, '_getType');
        finishTool(call, kind === undefined ? output : objectOf(output)['content']);
      });
    },
    handleToolError: fail,
  };
  return handler;
}

interface CallbackManager {
  handlers: readonly { name: string }[];
  addHandler(handler: LangChainCallbackHandler, inherit: boolean): void;
}

function streamed(client: Client, iterator: object): object {
  const { scopes } = client.telemetry;
  const work = startWork(client);
  for (const name of ['next', 'return', 'throw']) {
    const original = methodOf(iterator, name);
    if (original === undefined) continue;
    Object.defineProperty(iterator, name, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        const result = scopes.run(work.scope, () => original.apply(iterator, args));
        const settle = (): void => {
          for (const call of work.open) {
            if (name === 'next') call.chunk();
            else call.cancel();
          }
        };
        return observe(result, settle, () => undefined);
      },
    });
  }
  return iterator;
}

export function langChainIntegration(options: GenAiOptions = {}): Integration {
  return instrumentation('LangChain', (client) => {
    const handler = createLangChainCallbackHandler(options);
    const { scopes } = client.telemetry;
    const inWork = (run: () => unknown): unknown =>
      canTrace(client) ? scopes.run(startWork(client).scope, run) : run();
    return stopAll([
      onCall('langchain.configure', (original, self, args) => {
        const given = canTrace(client) ? args.with(0, args[0] ?? [handler]) : args;
        const manager = Reflect.apply(original, self, given) as CallbackManager | undefined;
        if (
          canTrace(client) &&
          manager?.handlers.some(({ name }) => name === HANDLER_NAME) === false
        ) {
          manager.addHandler(handler, true);
        }
        return manager;
      }),
      onCall('langchain.generate', (original, self, args) =>
        inWork(() => Reflect.apply(original, self, args)),
      ),
      onCall('langchain.tool', (original, self, args) =>
        inWork(() => Reflect.apply(original, self, args)),
      ),
      onCall('langchain.decide', (original, self, args) => {
        const run = (): unknown => Reflect.apply(original, self, args);
        if (!canTrace(client) || isInsideModelCall()) return run();
        const { _provider: provider, model } = self as { _provider?: unknown; model?: unknown };
        const { state, questions } = objectOf(args[0]);
        const place = { provider: stringOf(provider) ?? 'langchain', origin: ORIGIN };
        const described = decisionCall(place, stringOf(model), encodeContent(state), questions);
        const { call, result } = traceModelCall(client, described, options, run);
        return settled(call, result, (answered) => {
          call.finish(() =>
            answerOfDecision(answered, usageOf(objectOf(answered)['usage_metadata'])),
          );
        });
      }),
      onCall('langchain.stream', (original, self, args) => {
        const iterator = Reflect.apply(original, self, args) as object;
        return canTrace(client) ? streamed(client, iterator) : iterator;
      }),
    ]);
  });
}

function embeddingsCall(embeddings: Json, input: unknown): ModelCall {
  return {
    operation: 'embeddings',
    origin: ORIGIN,
    provider: stringOf(listOf(embeddings['lc_namespace']).at(-1)),
    model: stringOf(embeddings['model']) ?? stringOf(embeddings['modelName']),
    contents: () => inputAttributes(input),
  };
}

export function instrumentLangChainEmbeddings<T extends object>(
  embeddings: T,
  options: GenAiOptions = {},
): T {
  for (const name of ['embedQuery', 'embedDocuments']) {
    replaceMethod(embeddings, name, (original, self, args) => {
      const run = (): unknown => Reflect.apply(original, self, args);
      const client = currentClient();
      if (!canTrace(client) || isInsideModelCall()) return run();
      const described = embeddingsCall(objectOf(self), args[0]);
      const { call, result } = traceModelCall(client, described, options, run);
      return settled(call, result, () => {
        call.finish();
      });
    });
  }
  return embeddings;
}
