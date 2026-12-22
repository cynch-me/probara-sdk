import {
  getActiveSpan,
  getTraceData,
  continueTrace,
  startNewTrace,
  type Client,
  type Scope,
  type TraceData,
} from '@probara/error-core';
import { currentClient, flush, scopeStorage } from '../../sdk.js';
import { attempt } from '../lifecycle.js';
import { agentCall, finishTool, settled, toolCall } from './agents.js';
import { inConversation } from './conversation.js';
import {
  canTrace,
  inside,
  openModelSpan,
  withRecording,
  type GenAiOptions,
  type ModelSpan,
} from './model-call.js';

const ORIGIN = 'auto.ai.flue';

/** Two instrumentations of this SDK never run at once: the library refuses the second. */
const KEY = Symbol.for('probara.flue');

/** How many submissions, tasks and tools are remembered while nothing says how they ended. */
const MAX_REMEMBERED = 1000;

const FLUSH_TIMEOUT_MS = 2000;

export type FlueOptions = GenAiOptions;

/** What `observe` reads of an event of the library. */
export interface FlueObservation {
  type: string;
  agentName?: string;
  conversationId?: string;
  submissionId?: string;
  operationId?: string;
  taskId?: string;
  agent?: string;
  toolName?: string;
  toolCallId?: string;
  description?: string;
  args?: unknown;
  result?: unknown;
  effectiveResult?: unknown;
  isError?: boolean;
  errorInfo?: { type?: string; name?: string; message?: string; stack?: string };
}

export interface FlueOperation {
  type: string;
  operationId?: string;
  toolCallId?: string;
}

export interface FlueContext {
  agentName?: string;
  conversationId?: string;
  submissionId?: string;
  taskId?: string;
  traceCarrier?: { traceparent: string };
}

/** What `instrument()` of `@flue/runtime` takes. */
export interface FlueInstrumentation {
  key: symbol;
  observe(observation: FlueObservation, context: object): void;
  interceptor<T>(
    operation: FlueOperation,
    context: FlueContext,
    next: () => Promise<T>,
  ): Promise<T>;
  dispose(): Promise<void>;
}

/** A map that forgets its oldest entries. */
class Recent<V> extends Map<string, V> {
  override set(key: string, value: V): this {
    super.set(key, value);
    const [oldest] = this.keys();
    if (this.size > MAX_REMEMBERED && oldest !== undefined) this.delete(oldest);
    return this;
  }
}

/** Who asked for a submission. */
interface Admission {
  scope: Scope;
  trace: TraceData | undefined;
}

/**
 * Runs a submission in the scope and the trace of who asked for it: the library runs them all from
 * one loop, which stays in the context of the first. Nobody here asked for one that another process
 * stored, so it leaves that context.
 */
function runAdmitted<T>(client: Client, admission: Admission | undefined, run: () => T): T {
  if (admission === undefined) {
    const alone = (): T => client.withIsolationScope(() => startNewTrace(run));
    return scopeStorage()?.exit(alone) ?? alone();
  }
  const { scope, trace } = admission;
  return client.telemetry.scopes.run(scope, () =>
    trace === undefined
      ? startNewTrace(run)
      : continueTrace({ sentryTrace: trace['sentry-trace'], baggage: trace.baggage }, run),
  );
}

/** The error of a tool: the library catches it, and tells of it with these fields. */
function errorOf({ errorInfo }: FlueObservation): Error {
  const error = new Error(errorInfo?.message ?? 'The tool failed');
  error.name = errorInfo?.name ?? errorInfo?.type ?? 'Error';
  if (errorInfo?.stack !== undefined) error.stack = errorInfo.stack;
  return error;
}

function resultOf({ effectiveResult, result }: FlueObservation): unknown {
  const content = (result as { content?: unknown } | null | undefined)?.content;
  return effectiveResult ?? content ?? result;
}

/**
 * What to hand to `instrument()` of `@flue/runtime`: its agents and their tools become spans, over
 * those that the `PiAi` integration records of its models.
 *
 *     instrument(Probara.createFlueInstrumentation());
 */
export function createFlueInstrumentation(options: FlueOptions = {}): FlueInstrumentation {
  const agents = new Map<string, ModelSpan>();
  const tools = new Recent<ModelSpan>();
  const admissions = new Recent<Admission>();
  const tasks = new Recent<string>();

  /** The operation of an agent does not know its name nor its conversation: the events do. */
  function nameAgent(observation: FlueObservation): void {
    const { operationId, conversationId, agentName, taskId } = observation;
    const span = operationId === undefined ? undefined : agents.get(operationId)?.span;
    if (span === undefined) return;
    if (conversationId !== undefined) span.setAttribute('gen_ai.conversation.id', conversationId);
    if (agentName === undefined || taskId !== undefined) return;
    span.setAttribute('gen_ai.agent.name', agentName).updateName(`invoke_agent ${agentName}`);
  }

  function endTool(client: Client, id: string, observation: FlueObservation): void {
    const call = tools.get(id);
    if (call === undefined) return;
    tools.delete(id);
    if (observation.isError !== true) {
      finishTool(call, resultOf(observation));
      return;
    }
    const error = errorOf(observation);
    if (observation.errorInfo !== undefined) {
      inside(call, () =>
        client.captureException(error, { mechanism: { type: ORIGIN, handled: true } }),
      );
    }
    call.fail(error);
  }

  function follow(client: Client, observation: FlueObservation): void {
    nameAgent(observation);
    const { type, submissionId, taskId, agent, toolCallId, conversationId } = observation;
    if (submissionId !== undefined) {
      if (type === 'submission_queued') {
        const trace = getActiveSpan() === undefined ? undefined : getTraceData();
        admissions.set(submissionId, { scope: client.scope, trace });
      } else if (type === 'submission_settled') admissions.delete(submissionId);
    }
    if (taskId !== undefined) {
      if (type === 'task_start' && agent !== undefined) tasks.set(taskId, agent);
      else if (type === 'task') tasks.delete(taskId);
    }
    if (toolCallId === undefined) return;
    if (type === 'tool_start' && canTrace(client)) {
      const { toolName: name = 'tool', description, args: input } = observation;
      const described = toolCall(ORIGIN, { name, description, id: toolCallId, input });
      const attributes = { ...described.attributes, 'gen_ai.conversation.id': conversationId };
      tools.set(toolCallId, openModelSpan(client, { ...described, attributes }, options));
    } else if (type === 'tool') endTool(client, toolCallId, observation);
  }

  function runAgent<T>(
    client: Client,
    id: string,
    context: FlueContext,
    next: () => Promise<T>,
  ): Promise<T> {
    const { taskId, agentName, conversationId, traceCarrier } = context;
    const name = (taskId === undefined ? undefined : tasks.get(taskId)) ?? agentName;
    const described = agentCall(ORIGIN, name, { 'gen_ai.conversation.id': conversationId });
    const run = (): Promise<T> => {
      const call = openModelSpan(client, described, options);
      agents.set(id, call);
      const done = inside(call, next).finally(() => agents.delete(id));
      return settled(call, done, () => {
        call.finish();
      });
    };
    return traceCarrier === undefined || getActiveSpan() !== undefined
      ? run()
      : continueTrace({ traceparent: traceCarrier.traceparent }, run);
  }

  return {
    key: KEY,
    observe(observation) {
      const client = currentClient();
      if (client === undefined) return;
      attempt(() => {
        follow(client, observation);
      });
    },
    interceptor({ type, operationId, toolCallId }, context, next) {
      const client = currentClient();
      if (client === undefined) return next();
      if (type === 'tool') {
        const call = toolCallId === undefined ? undefined : tools.get(toolCallId);
        return call === undefined ? next() : inside(call, next);
      }
      if (type === 'model') {
        return inConversation(context.conversationId, () => withRecording(options, next));
      }
      if (type !== 'agent' || operationId === undefined) return next();
      // external: Flue wraps each submission in an operation that has its id; the run is the inner one.
      if (operationId === context.submissionId) {
        return runAdmitted(client, admissions.get(operationId), next);
      }
      if (!canTrace(client) || agents.has(operationId)) return next();
      return runAgent(client, operationId, context, next);
    },
    async dispose() {
      for (const call of tools.values()) call.cancel();
      for (const known of [tools, agents, admissions, tasks]) known.clear();
      await flush(FLUSH_TIMEOUT_MS);
    },
  };
}
