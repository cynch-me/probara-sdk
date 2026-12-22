import type { Attributes } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { observe } from '../promises.js';
import { encodeContent } from './content.js';
import { inConversation } from './conversation.js';
import { textPart } from './messages.js';
import {
  canTrace,
  inputAttributes,
  traceModelCall,
  type GenAiOptions,
  type ModelCall,
  type ModelSpan,
} from './model-call.js';
import { methodOf } from './values.js';

export interface AgentOptions extends GenAiOptions {
  name: string;
  model?: string;
  provider?: string;
  conversationId?: string;
  input?: unknown;
}

export interface ToolOptions extends GenAiOptions {
  name: string;
  type?: string;
  description?: string;
  callId?: string;
  input?: unknown;
}

export function settled<T>(call: ModelSpan, result: T, finish: (value: unknown) => void): T {
  if (methodOf(result, 'then') === undefined) {
    finish(result);
    return result;
  }
  return observe(result, finish, (error) => {
    call.fail(error);
  });
}

function trace<T>(
  described: ModelCall,
  options: GenAiOptions,
  run: () => T,
  finish: (call: ModelSpan, value: unknown) => void,
): T {
  const client = currentClient();
  if (!canTrace(client)) return run();
  const { call, result } = traceModelCall(client, described, options, run);
  return settled(call, result, (value) => {
    finish(call, value);
  });
}

export function agentCall(
  origin: string,
  name: string | undefined,
  attributes: Attributes = {},
  contents?: () => Attributes,
): ModelCall {
  return {
    operation: 'invoke_agent',
    origin,
    target: name ?? '',
    attributes: { 'gen_ai.agent.name': name, ...attributes },
    ...(contents === undefined ? {} : { contents }),
  };
}

export interface ToolCallView {
  name: string;
  type?: string | undefined;
  description?: string | undefined;
  id?: string | undefined;
  input?: unknown;
}

export function toolCall(origin: string, tool: ToolCallView): ModelCall {
  const { name, type = 'function', description, id, input } = tool;
  return {
    operation: 'execute_tool',
    origin,
    target: name,
    attributes: {
      'gen_ai.tool.name': name,
      'gen_ai.tool.type': type,
      'gen_ai.tool.description': description,
      'gen_ai.tool.call.id': id,
    },
    contents: () => ({ 'gen_ai.tool.call.arguments': encodeContent(input) }),
  };
}

export function finishTool(call: ModelSpan, result: unknown): void {
  if (call.recording.outputs) {
    call.span?.setAttribute('gen_ai.tool.call.result', encodeContent(result));
  }
  call.finish();
}

export function traceAgent<T>(options: AgentOptions, callback: () => T): T {
  const { name, model, provider, conversationId, input } = options;
  const described: ModelCall = {
    ...agentCall('manual', name, { 'gen_ai.conversation.id': conversationId }, () =>
      input === undefined ? {} : inputAttributes(input),
    ),
    model,
    provider,
  };
  return inConversation(conversationId, () =>
    trace(described, options, callback, (call, value) => {
      const content = value === undefined ? undefined : encodeContent(value);
      call.finish(() => ({ parts: content === undefined ? [] : [[textPart(content)]] }));
    }),
  );
}

export function traceTool<T>(options: ToolOptions, callback: () => T): T {
  const { name, type, description, callId: id, input } = options;
  return trace(
    toolCall('manual', { name, type, description, id, input }),
    options,
    callback,
    finishTool,
  );
}
