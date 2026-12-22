/**
 * The loops of the Anthropic SDK that run the tools of the app: the tool runner of its messages,
 * and the one of a managed session.
 */
import type { Client } from '@probara/error-core';
import { getActiveSpan, startNewTrace } from '@probara/error-core';
import { currentClient, scopeStorage } from '../../sdk.js';
import { stopAll } from '../calls.js';
import { attempt } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import { observe } from '../promises.js';
import { agentCall, finishTool, toolCall } from './agents.js';
import { inConversation } from './conversation.js';
import { inside, openModelSpan, type GenAiOptions, type ModelSpan } from './model-call.js';
import { replaceMethod } from './provider.js';
import { listOf, methodOf, objectOf, stringOf } from './values.js';

const ORIGIN = 'auto.ai.anthropic';

/** The options of the running integration, for the tools it changed; none once it stopped. */
let running: GenAiOptions | undefined;

/** An error the runner tells the model about is seen nowhere else, unless the tool meant it. */
function reportError(client: Client, call: ModelSpan, error: unknown, context: unknown): void {
  const { toolUse, toolUseBlock } = objectOf(context);
  const isRunner = (toolUse ?? toolUseBlock) !== undefined;
  if (!isRunner || objectOf(error)['name'] === 'ToolError') return;
  inside(call, () =>
    client.captureException(error, { mechanism: { type: ORIGIN, handled: true } }),
  );
}

function runTool(
  options: GenAiOptions | undefined,
  original: AnyFunction,
  tool: unknown,
  args: unknown[],
): unknown {
  const run = (): unknown => Reflect.apply(original, tool, args);
  const client = currentClient();
  if (client === undefined || options === undefined) return run();
  const [input, context] = args;
  const { toolUse, toolUseBlock, signal } = objectOf(context);
  const { name, description } = objectOf(tool);
  const call = attempt(() =>
    openModelSpan(
      client,
      toolCall(ORIGIN, {
        name: stringOf(name) ?? 'tool',
        description: stringOf(description),
        id: stringOf(objectOf(toolUse ?? toolUseBlock)['id']),
        input,
      }),
      options,
    ),
  );
  if (call === undefined) return run();
  const failed = (error: unknown): void => {
    if (signal instanceof AbortSignal && signal.aborted) call.cancel();
    else {
      attempt(() => {
        reportError(client, call, error, context);
      });
      call.fail(error);
    }
  };
  let result: unknown;
  try {
    result = inside(call, run);
  } catch (error) {
    failed(error);
    throw error;
  }
  const done = (value: unknown): void => {
    finishTool(call, value);
  };
  if (methodOf(result, 'then') !== undefined) return observe(result, done, failed);
  attempt(() => {
    done(result);
  });
  return result;
}

/** A toolset has no name: the SDK runs its members by itself. */
function followTools(tools: unknown, given?: GenAiOptions): void {
  for (const tool of listOf(tools)) {
    if (stringOf(objectOf(tool)['name']) === undefined) continue;
    attempt(() => {
      replaceMethod(tool, 'run', (original, self, args) =>
        runTool(given ?? running, original, self, args),
      );
    });
  }
}

const toolsOf = (runner: unknown): unknown => {
  const { params, tools } = objectOf(runner);
  return objectOf(params)['tools'] ?? tools;
};

/** Follows the tools of `runner`, and those it is given later. */
export function followRunner(runner: unknown, options: GenAiOptions): void {
  attempt(() => {
    followTools(toolsOf(runner), options);
    replaceMethod(runner, 'addTools', (original, self, args) => {
      followTools(args, options);
      return Reflect.apply(original, self, args);
    });
    replaceMethod(runner, 'setMessagesParams', (original, self, args) => {
      const result: unknown = Reflect.apply(original, self, args);
      followTools(
        attempt(() => toolsOf(runner)),
        options,
      );
      return result;
    });
  });
}

type Step = (...args: unknown[]) => Promise<unknown>;

/** One agent for the session `steps` goes through, from its first step until it has stopped. */
function followSession(
  client: Client,
  options: GenAiOptions,
  runner: unknown,
  steps: object,
): void {
  const id = stringOf(objectOf(runner)['sessionId']);
  const described = {
    ...agentCall(ORIGIN, undefined, { 'gen_ai.conversation.id': id }),
    provider: 'anthropic',
  };
  const start = (): ModelSpan => openModelSpan(client, described, options);
  let call: ModelSpan | undefined;
  const open = (): ModelSpan => {
    const isAlone = getActiveSpan() === undefined && scopeStorage()?.getStore() === undefined;
    return (call ??= isAlone ? client.withIsolationScope(() => startNewTrace(start)) : start());
  };
  const fail = (error: unknown): void => {
    call?.fail(error);
  };
  const methods = steps as Record<'next' | 'return', Step>;
  const { next, return: stop } = methods;
  methods.next = (...args) => {
    const step = (): Promise<unknown> => Reflect.apply(next, steps, args);
    const opened = attempt(open);
    if (opened === undefined) return step();
    return observe(
      inside(opened, () => inConversation(id, step)),
      (result) => {
        if (objectOf(result)['done'] === true) opened.finish();
      },
      fail,
    );
  };
  methods.return = (...args) =>
    observe(
      Reflect.apply(stop, steps, args),
      () => {
        call?.finish();
      },
      fail,
    );
}

/** Follows the sessions that `runner` goes through with `iterate`, and their tools. */
function runSession(options: GenAiOptions, runner: unknown, iterate: () => unknown): unknown {
  const steps = iterate();
  const client = currentClient();
  if (client !== undefined) {
    followTools(toolsOf(runner), options);
    attempt(() => {
      followSession(client, options, runner, steps as object);
    });
  }
  return steps;
}

/** Follows the runner of one session, which an app iterates. */
export function followSessionRunner(runner: unknown, options: GenAiOptions): void {
  attempt(() => {
    const own = runner as Record<symbol, AnyFunction>;
    const iterate = own[Symbol.asyncIterator];
    if (iterate === undefined) return;
    own[Symbol.asyncIterator] = () =>
      runSession(options, runner, () => Reflect.apply(iterate, runner, []));
  });
}

/** Follows the tools that every runner of the SDK runs. */
export function followRunners(options: GenAiOptions): () => void {
  running = options;
  return stopAll([
    onCall('anthropic.runner', (original, self, args) => {
      followTools(toolsOf(self));
      return Reflect.apply(original, self, args);
    }),
    onCall('anthropic.tool', (original, self, args) => {
      followTools([args[0]]);
      return Reflect.apply(original, self, args);
    }),
    onCall('anthropic.session', (original, self, args) =>
      runSession(options, self, () => Reflect.apply(original, self, args)),
    ),
    () => {
      if (running === options) running = undefined;
    },
  ]);
}
