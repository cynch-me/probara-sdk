import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Client, Integration } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { stopAll } from '../calls.js';
import { attempt, instrumentation } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import { observe } from '../promises.js';
import { agentCall, finishTool, toolCall } from './agents.js';
import { encodeContent } from './content.js';
import { answerOfDecision, decisionCall } from './decide.js';
import { textPart, toolCallPart, type Part } from './messages.js';
import {
  canTrace,
  inputAttributes,
  inside,
  isAbort,
  openModelSpan,
  settingsOf,
  type Answer,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
  type Usage,
} from './model-call.js';
import { replaceMethod } from './provider.js';
import { listOf, methodOf, numberOf, objectOf, stringOf, type Json } from './values.js';
import { providerOf } from './vercel-tracer.js';

const ORIGIN = 'auto.ai.mastra';
const EXPORTER = 'probara';
const MOST_OPEN = 1000;
const FLUSH_MS = 2000;

export interface MastraOptions extends GenAiOptions {
  /**
   * Gives the `Mastra` of an app that configured no observability one with `@mastra/observability`,
   * when the app has that package: without it Mastra reports no work. On unless it is `false`.
   */
  bootstrapObservability?: boolean | undefined;
}

type Kind = 'agent' | 'chat' | 'embeddings' | 'tool' | 'decide';

/** The spans of Mastra that are work of an agent. The others give their children to their parent. */
const KINDS: Readonly<Record<string, Kind | undefined>> = {
  agent_run: 'agent',
  workflow_run: 'agent',
  model_generation: 'chat',
  rag_embedding: 'embeddings',
  tool_call: 'tool',
  mcp_tool_call: 'tool',
  client_tool_call: 'tool',
  provider_tool_call: 'tool',
  classifier_evaluation: 'decide',
};

interface Followed {
  kind: Kind | undefined;
  parent: string | undefined;
  call: ModelSpan | undefined;
  conversation: string | undefined;
  used: Answer;
}

/** The spans of Mastra that are open, by their id. */
const followed = new Map<string, Followed>();

function nearest(id: string | undefined): Followed | undefined {
  let found = id === undefined ? undefined : followed.get(id);
  for (let step = 0; found !== undefined && found.call === undefined; step++) {
    if (step === MOST_OPEN) return undefined;
    found = found.parent === undefined ? undefined : followed.get(found.parent);
  }
  return found;
}

function describe(kind: Kind, span: Json, conversation: string | undefined): ModelCall {
  const { attributes, input, entityName, entityId } = span;
  const known = objectOf(attributes);
  const name = stringOf(entityName) ?? stringOf(entityId);
  const provider = providerOf(known['provider']);
  const inThread = { 'gen_ai.conversation.id': conversation };
  switch (kind) {
    case 'agent':
      return agentCall(ORIGIN, name, inThread, () =>
        inputAttributes(input, known['instructions'] ?? known['prompt'], known['availableTools']),
      );
    case 'tool': {
      const described = toolCall(ORIGIN, {
        name: name ?? 'tool',
        type: stringOf(known['toolType']),
        description: stringOf(known['toolDescription']),
        id: stringOf(known['toolCallId']),
        input,
      });
      return { ...described, attributes: { ...described.attributes, ...inThread } };
    }
    case 'decide': {
      const { state, questions } = objectOf(input);
      const place = { provider: provider ?? '', origin: ORIGIN };
      return {
        ...decisionCall(place, stringOf(known['modelId']), encodeContent(state), questions),
        attributes: inThread,
      };
    }
    default:
      return {
        operation: kind,
        origin: ORIGIN,
        provider,
        model: stringOf(known['model']),
        attributes: { ...settingsOf(known['parameters']), ...inThread },
        contents: () =>
          inputAttributes(objectOf(input)['messages'] ?? input, undefined, known['tools']),
      };
  }
}

function usageOfMastra(given: unknown): Usage {
  const { inputTokens, outputTokens, totalTokens, inputDetails, outputDetails } = objectOf(given);
  const { cacheRead, cacheWrite } = objectOf(inputDetails);
  return {
    input: numberOf(inputTokens),
    output: numberOf(outputTokens),
    total: numberOf(totalTokens),
    cacheRead: numberOf(cacheRead),
    cacheCreation: numberOf(cacheWrite),
    reasoning: numberOf(objectOf(outputDetails)['reasoning']),
  };
}

const USAGE = ['input', 'output', 'total', 'cacheRead', 'cacheCreation', 'reasoning'] as const;

function sumOf(first: Usage = {}, second: Usage = {}): Usage {
  return Object.fromEntries(
    USAGE.filter((key) => (first[key] ?? second[key]) !== undefined).map((key) => [
      key,
      (first[key] ?? 0) + (second[key] ?? 0),
    ]),
  );
}

function partsOf(output: unknown): Part[] {
  if (output === undefined || output === null) return [];
  const { text, object, toolCalls } = objectOf(output);
  const said = stringOf(typeof output === 'string' ? output : text);
  const calls = listOf(toolCalls).map((raw) => {
    const call = objectOf(raw);
    return toolCallPart(objectOf(call['payload'] ?? call));
  });
  const parts = [
    ...(said === undefined || said === '' ? [] : [textPart(said)]),
    ...(object === undefined ? [] : [textPart(encodeContent(object) ?? '')]),
    ...calls,
  ];
  if (parts.length > 0 || typeof output === 'string' || 'text' in objectOf(output)) return parts;
  return [textPart(encodeContent(output) ?? '')];
}

function finish(entry: Followed, span: Json): void {
  const { call, kind, used } = entry;
  if (call === undefined) return;
  const { attributes, output, errorInfo } = span;
  const known = objectOf(attributes);
  const error = objectOf(errorInfo);
  const failed =
    errorInfo === undefined || errorInfo === null
      ? undefined
      : (stringOf(error['name']) ?? stringOf(error['id']) ?? 'Error');
  const isCancelled = failed !== undefined && /abort/i.test(failed);
  const end = (read: () => Answer): void => {
    if (isCancelled) call.cancel(read);
    else call.finish(() => ({ ...read(), failed }));
  };
  if (kind === 'tool') {
    if (failed === undefined) finishTool(call, output);
    else end(() => ({}));
    return;
  }
  if (kind === 'decide') {
    end(() => answerOfDecision(output, usageOfMastra(known['usage'])));
    return;
  }
  if (kind === 'agent') {
    end(() => ({ ...used, parts: [partsOf(output)] }));
    return;
  }
  const { completionStartTime, finishReason, responseId, responseModel, streaming } = known;
  const started = span['startTime'];
  const reason = stringOf(finishReason);
  const answer: Answer = {
    id: stringOf(responseId),
    model: stringOf(responseModel),
    usage: usageOfMastra(known['usage']),
    finishReasons: reason === undefined ? [] : [reason],
    parts: [partsOf(output)],
    streaming: streaming === true ? true : undefined,
    timeToFirstChunk:
      completionStartTime instanceof Date && started instanceof Date
        ? (completionStartTime.getTime() - started.getTime()) / 1000
        : undefined,
  };
  const above = nearest(entry.parent);
  if (above?.kind === 'agent') {
    above.used = {
      model: answer.model ?? stringOf(known['model']) ?? above.used.model,
      usage: sumOf(above.used.usage, answer.usage),
    };
  }
  end(() => answer);
}

/** An exporter of Mastra's own tracing that makes our spans of it. */
class Exporter {
  readonly name = EXPORTER;

  constructor(readonly options: GenAiOptions) {}

  exportTracingEvent({
    type,
    exportedSpan,
  }: {
    type: string;
    exportedSpan: unknown;
  }): Promise<void> {
    attempt(() => {
      const span = objectOf(exportedSpan);
      if (span['isEvent'] === true) return;
      const id = String(span['id']);
      if (type === 'span_started') this.#start(id, span);
      if (type !== 'span_ended') return;
      const entry = followed.get(id);
      if (entry === undefined) return;
      try {
        finish(entry, span);
      } finally {
        followed.delete(id);
      }
    });
    return Promise.resolve();
  }

  async flush(): Promise<void> {
    const late = new Promise<void>((resolve) => setTimeout(resolve, FLUSH_MS).unref());
    await Promise.race([currentClient()?.flush(), late]).catch(() => undefined);
  }

  shutdown(): Promise<void> {
    return this.flush();
  }

  #start(id: string, span: Json): void {
    const client = currentClient();
    if (!canTrace(client) || followed.has(id)) return;
    const { type, parentSpanId, attributes, metadata } = span;
    const kind = KINDS[String(type)];
    const parent = stringOf(parentSpanId);
    const above = nearest(parent);
    const conversation =
      stringOf(objectOf(attributes)['conversationId']) ??
      stringOf(objectOf(metadata)['threadId']) ??
      above?.conversation;
    const open = (): ModelSpan | undefined =>
      kind === undefined
        ? undefined
        : openModelSpan(client, describe(kind, span, conversation), this.options);
    const call = above?.call === undefined ? open() : inside(above.call, open);
    const [oldest] = followed;
    if (followed.size >= MOST_OPEN && oldest !== undefined) {
      oldest[1].call?.cancel();
      followed.delete(oldest[0]);
    }
    followed.set(id, { kind, parent, call, conversation, used: {} });
  }
}

const MOST_CAUSES = 10;
const reported = new WeakSet<object>();

/** Mastra wraps a failure in others on its way out: they all count as the same one. */
function report(client: Client, error: unknown): void {
  const chain: object[] = [];
  let next: unknown = error;
  while (typeof next === 'object' && next !== null && chain.length < MOST_CAUSES) {
    chain.push(next);
    next = (next as { cause?: unknown }).cause;
  }
  const isKnown = chain.some((link) => reported.has(link));
  for (const link of chain) reported.add(link);
  if (isKnown || chain.some(isAbort)) return;
  client.captureException(error, { mechanism: { type: ORIGIN, handled: true } });
}

/** The span of ours that is nearest to a span of Mastra, which may be one it does not export. */
function callOf(span: unknown): ModelSpan | undefined {
  let current = objectOf(span);
  for (let step = 0; step < MOST_OPEN; step++) {
    const found = nearest(stringOf(current['id']));
    if (found?.call !== undefined) return found.call;
    const { parent } = current;
    if (typeof parent !== 'object' || parent === null) return undefined;
    current = objectOf(parent);
  }
  return undefined;
}

/** Runs the work of a span of Mastra with ours as the active one. */
function work(original: AnyFunction, self: unknown, args: unknown[]): unknown {
  const client = currentClient();
  const call = canTrace(client) ? attempt(() => callOf(self)) : undefined;
  if (client === undefined || call?.isOpen !== true) return Reflect.apply(original, self, args);
  return inside(call, () => {
    const failed = (error: unknown): void => {
      attempt(() => {
        inside(call, () => {
          report(client, error);
        });
      });
    };
    try {
      const result = Reflect.apply(original, self, args);
      return methodOf(result, 'then') === undefined
        ? result
        : observe(result, () => undefined, failed);
    } catch (error) {
      failed(error);
      throw error;
    }
  });
}

const RUNNERS = ['executeInContext', 'executeInContextSync'];

function followWork(span: unknown): void {
  for (const name of RUNNERS) {
    let holder: unknown = span;
    while (holder !== null && holder !== undefined && !Object.hasOwn(holder, name)) {
      holder = Object.getPrototypeOf(holder);
    }
    if (holder !== null && holder !== undefined) replaceMethod(holder, name, work);
  }
}

function followInstance(instance: unknown, exporter: Exporter): void {
  replaceMethod(instance, 'startSpan', (original, self, args) => {
    const span = Reflect.apply(original, self, args);
    attempt(() => {
      followWork(span);
    });
    return span;
  });
  const known = listOf(methodOf(instance, 'getExporters')?.call(instance));
  if (known.some((one) => objectOf(one)['name'] === EXPORTER)) return;
  methodOf(instance, 'registerExporter')?.call(instance, exporter);
}

let isWarned = false;

function loadObservability(): Json | undefined {
  for (const from of [process.argv[1], join(process.cwd(), 'index.js')]) {
    if (from === undefined) continue;
    const found = attempt(() => createRequire(from)('@mastra/observability') as unknown);
    if (found !== undefined) return objectOf(found);
  }
  if (!isWarned) {
    isWarned = true;
    console.warn(
      '[probara] Mastra reports no work without @mastra/observability: install it to see the runs of your agents',
    );
  }
  return undefined;
}

type Constructor = new (config: object) => object;

function attach(mastra: unknown, options: MastraOptions): void {
  const register = methodOf(mastra, 'registerExporter');
  if (register === undefined || !canTrace(currentClient())) return;
  const exporter = new Exporter(options);
  const { observability } = objectOf(mastra);
  const main = methodOf(observability, 'getDefaultInstance')?.call(observability);
  const listed = methodOf(observability, 'listInstances')?.call(observability);
  const instances = new Set([main, ...(listed instanceof Map ? listed.values() : [])]);
  instances.delete(undefined);
  if (instances.size > 0) {
    for (const instance of instances) followInstance(instance, exporter);
    return;
  }
  if (options.bootstrapObservability === false) return;
  const { Observability, DefaultObservabilityInstance: Instance } = loadObservability() ?? {};
  if (typeof Observability !== 'function' || typeof Instance !== 'function') return;
  const instance = new (Instance as Constructor)({ serviceName: 'mastra', exporters: [exporter] });
  followInstance(instance, exporter);
  register.call(mastra, exporter, instance, new (Observability as Constructor)({}));
}

/** The constructor of `Mastra` ends with a call of `setLogger`, once its observability is known. */
const POINTS = ['mastra.ready', 'mastra.observability'];

export function mastraIntegration(options: MastraOptions = {}): Integration {
  return instrumentation('Mastra', () =>
    stopAll(
      POINTS.map((point) =>
        onCall(point, (original, self, args) => {
          const result = Reflect.apply(original, self, args);
          attempt(() => {
            attach(self, options);
          });
          return result;
        }),
      ),
    ),
  );
}

/** Follows the agents of `mastra`, the same object: for an app that bundles `@mastra/core`. */
export function instrumentMastra<T extends object>(mastra: T, options: MastraOptions = {}): T {
  attempt(() => {
    attach(mastra, options);
  });
  return mastra;
}
