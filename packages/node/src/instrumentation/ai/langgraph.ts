import { getActiveSpan, type Client, type Integration, type Span } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { inside, stopAll } from '../calls.js';
import { instrumentation } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import { agentCall, settled } from './agents.js';
import { encodeContent } from './content.js';
import { messageOf, textPart, type Part } from './messages.js';
import { canTrace, inputAttributes, traceModelCall, type GenAiOptions } from './model-call.js';
import { replaceMethod } from './provider.js';
import { StreamWatch, followReadable, type AnswerReader } from './streams.js';
import { listOf, objectOf, stringOf } from './values.js';

const running = new WeakMap<Span, object>();

function inputOf(given: unknown) {
  const { messages } = objectOf(given);
  if (messages !== undefined) return inputAttributes(messages);
  return given === undefined || given === null ? {} : inputAttributes(encodeContent(given));
}

function lastMessage(state: unknown): Part[] | undefined {
  const last = listOf(objectOf(state)['messages']).at(-1);
  return last === undefined ? undefined : messageOf(last).parts;
}

function outputOf(state: unknown): Part[] {
  const content = state === undefined || state === null ? undefined : encodeContent(state);
  return lastMessage(state) ?? (content === undefined ? [] : [textPart(content)]);
}

function readUpdates(outputs: boolean): AnswerReader {
  let last: Part[] = [];
  return {
    add(update) {
      if (!outputs) return;
      const states = [update, ...Object.values(objectOf(update))];
      last = states.map(lastMessage).find((parts) => parts !== undefined) ?? last;
    },
    answer: () => ({ parts: [last] }),
  };
}

function traceGraph(
  client: Client | undefined,
  options: GenAiOptions,
  original: AnyFunction,
  self: unknown,
  args: unknown[],
): unknown {
  const run = (): unknown => Reflect.apply(original, self, args);
  const active = getActiveSpan();
  if (!canTrace(client) || (active !== undefined && running.get(active) === self)) return run();
  const name = stringOf(objectOf(args[1])['runName']) ?? stringOf(objectOf(self)['name']);
  const described = agentCall('auto.ai.langgraph', name, {}, () => inputOf(args[0]));
  const { call, result } = traceModelCall(client, described, options, () => {
    const span = getActiveSpan();
    if (span !== undefined) running.set(span, self as object);
    return run();
  });
  const { span } = call;
  if (span === undefined) return result;
  return settled(call, result, (value) => {
    if (value instanceof ReadableStream) {
      followReadable(value, new StreamWatch(call, readUpdates(call.recording.outputs)), (read) =>
        inside(client, span, read),
      );
    } else call.finish(() => ({ parts: [outputOf(value)] }));
  });
}

export function langGraphIntegration(options: GenAiOptions = {}): Integration {
  return instrumentation('LangGraph', (client) =>
    stopAll([
      onCall('langgraph.run', (original, self, args) =>
        traceGraph(client, options, original, self, args),
      ),
    ]),
  );
}

export function instrumentLangGraph<T extends object>(graph: T, options: GenAiOptions = {}): T {
  for (const name of ['invoke', 'stream']) {
    replaceMethod(graph, name, (original, self, args) =>
      traceGraph(currentClient(), options, original, self, args),
    );
  }
  return graph;
}
