import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  continueTrace,
  getTraceData,
  startNewTrace,
  type Client,
  type Integration,
} from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { attempt, instrumentation } from '../lifecycle.js';
import { onCall, type AnyFunction } from '../load.js';
import { observe } from '../promises.js';
import { agentCall, finishTool, settled, toolCall } from './agents.js';
import { inConversation } from './conversation.js';
import {
  canTrace,
  inside,
  isAbort,
  openModelSpan,
  traceModelCall,
  type GenAiOptions,
  type ModelSpan,
} from './model-call.js';
import { replaceMethod } from './provider.js';
import { listOf, methodOf, objectOf, stringOf, type Json } from './values.js';

const ORIGIN = 'auto.ai.pi_durable';
const RUN = 'probara-run';
const CONVERSATION = 'probara-conversation';
const OWN_KEYS: ReadonlySet<string> = new Set([RUN, CONVERSATION, 'sentry-trace', 'baggage']);

/** What the library stores with a submission and its tasks, and gives back with each of their phases. */
type Carrier = Readonly<Record<string, string | undefined>>;

interface Run {
  span: ModelSpan;
  conversation: string;
}

interface Phase {
  client: Client;
  options: GenAiOptions;
  callId?: string | undefined;
}

const phases = new AsyncLocalStorage<Phase>();

/** The document of a conversation where the library keeps its id, the same in every process. */
const PROVIDER_DOCUMENT = {
  definition: {
    kind: 'pi.provider',
    version: 1,
    scope: 'conversation',
    history: 'latest',
    fork: 'initial',
    initial: () => ({}),
    checkpointWhen: () => true,
  },
};

/** The runs of one harness: what happens between an input and its answer. */
class Runs {
  readonly #open = new Map<string, Promise<Run>>();
  readonly #submissions = new Map<unknown, string>();
  readonly #id = randomUUID();
  harness: unknown;

  constructor(
    readonly client: Client,
    readonly options: GenAiOptions,
    readonly context: unknown,
  ) {}

  submitted(carrier: Carrier, submission: unknown): void {
    this.#submissions.set(submission, String(carrier[RUN]));
  }

  of(carrier: Carrier): Promise<Run> {
    const id = String(carrier[RUN]);
    const known = this.#open.get(id) ?? this.#start(carrier);
    this.#open.set(id, known);
    return known;
  }

  /** Ends the run of `carrier` when `submission` is the one that started it. */
  answered(carrier: Carrier, submission: unknown, end: (span: ModelSpan) => void): void {
    const id = String(carrier[RUN]);
    const isKnown = [...this.#submissions.values()].includes(id);
    const owner = this.#submissions.get(submission);
    this.#submissions.delete(submission);
    if (owner === id || (owner === undefined && !isKnown)) this.end(carrier, end);
  }

  end(carrier: Carrier, end: (span: ModelSpan) => void): void {
    const id = String(carrier[RUN]);
    void this.#open.get(id)?.then(({ span }) => {
      end(span);
    });
    this.#open.delete(id);
  }

  close(): void {
    for (const run of this.#open.values())
      void run.then(({ span }) => {
        span.cancel();
      });
    this.#open.clear();
  }

  async #conversationOf(id: number): Promise<string> {
    try {
      const read = methodOf(this.harness, 'snapshot');
      const document = await read?.call(this.harness, PROVIDER_DOCUMENT, id, this.context);
      return stringOf(objectOf(document)['sessionId']) ?? `${this.#id}:${String(id)}`;
    } catch {
      return `${this.#id}:${String(id)}`;
    }
  }

  async #start(carrier: Carrier): Promise<Run> {
    const conversation = await this.#conversationOf(Number(carrier[CONVERSATION]));
    const described = agentCall(ORIGIN, undefined, { 'gen_ai.conversation.id': conversation });
    const start = (): ModelSpan => openModelSpan(this.client, described, this.options);
    const { 'sentry-trace': sentryTrace, baggage } = carrier;
    const span = this.client.withIsolationScope(() =>
      sentryTrace === undefined
        ? startNewTrace(start)
        : continueTrace({ sentryTrace, baggage }, start),
    );
    return { span, conversation };
  }
}

const GOES_ON: ReadonlySet<unknown> = new Set(['pi.generation', 'pi.tool', 'pi.compaction']);
const contexts = new WeakMap<object, { app: Json | undefined; carrier: Carrier | undefined }>();

const appOf = (context: unknown): unknown => {
  const known = contexts.get(objectOf(context));
  return known === undefined ? context : known.app;
};

/**
 * An adapter of the library's own telemetry, over the one of the app when it has one: it says when
 * a run starts, works and ends, with no content.
 */
function telemetryOf(
  runs: Runs,
  app: Json | undefined,
  carrier?: Carrier,
  own: { set?: (attributes: Json) => void; event?: (name: string, attributes: Json) => void } = {},
): object {
  const pass = (name: string, ...args: unknown[]): void => {
    methodOf(app, name)?.apply(app, args);
  };
  const linked = (link: unknown): unknown => ({
    ...objectOf(link),
    context: appOf(objectOf(link)['context']),
  });
  const context = {
    ...(app?.['metrics'] === undefined ? {} : { metrics: app['metrics'] }),
    propagation: {
      inject(given: unknown) {
        const known = contexts.get(objectOf(given));
        const propagation = app?.['propagation'];
        const carried = methodOf(propagation, 'inject')?.call(propagation, appOf(given));
        const all = { ...objectOf(carried), ...known?.carrier };
        return Object.keys(all).length === 0 ? undefined : all;
      },
      extract(given: unknown) {
        const all = Object.entries(objectOf(given)) as [string, string][];
        const isOwn = objectOf(given)[RUN] !== undefined;
        const rest = isOwn ? all.filter(([key]) => !OWN_KEYS.has(key)) : all;
        const propagation = app?.['propagation'];
        const extracted = methodOf(propagation, 'extract')?.call(
          propagation,
          rest.length === 0 ? undefined : Object.fromEntries(rest),
        );
        const parent = extracted === undefined ? app : objectOf(extracted);
        return telemetryOf(runs, parent, isOwn ? Object.fromEntries(all) : undefined);
      },
    },
    startSpan(options: unknown, callback: (span: unknown) => unknown): Promise<unknown> {
      return startSpan(runs, app, carrier, objectOf(options), callback);
    },
    addLink(link: unknown) {
      if (appOf(objectOf(link)['context']) !== undefined) pass('addLink', linked(link));
    },
    addEvent(name: string, attributes: unknown) {
      attempt(() => own.event?.(name, objectOf(attributes)));
      pass('addEvent', name, attributes);
    },
    setAttributes(attributes: unknown) {
      attempt(() => own.set?.(objectOf(attributes)));
      pass('setAttributes', attributes);
    },
    setStatus(status: unknown) {
      pass('setStatus', status);
    },
  };
  contexts.set(context, { app, carrier });
  return context;
}

async function startSpan(
  runs: Runs,
  app: Json | undefined,
  carrier: Carrier | undefined,
  options: Json,
  callback: (span: unknown) => unknown,
): Promise<unknown> {
  const attributes = objectOf(options['attributes']);
  const under = (work: (own: Json | undefined) => unknown): unknown => {
    const start = methodOf(app, 'startSpan');
    return start === undefined
      ? work(undefined)
      : start.call(app, options, (span: unknown) => work(objectOf(span)));
  };
  if (options['name'] === 'pi.durable.submit' && attributes['submission.type'] !== 'write') {
    const started: Carrier = {
      ...attempt(() => getTraceData()),
      [RUN]: randomUUID(),
      [CONVERSATION]: String(attributes['conversation.id']),
    };
    return under((span) =>
      callback(
        telemetryOf(runs, span, started, {
          set({ 'submission.id': id }) {
            if (id !== undefined) runs.submitted(started, id);
          },
        }),
      ),
    );
  }
  const isPhase = options['name'] === 'pi.durable.phase' && GOES_ON.has(attributes['task.name']);
  if (!isPhase || carrier?.[RUN] === undefined || !canTrace(runs.client)) {
    return under((span) => callback(telemetryOf(runs, span, carrier)));
  }
  return followPhase(runs, carrier, attributes, (own) =>
    under((span) => callback(telemetryOf(runs, span, carrier, own))),
  );
}

async function followPhase(
  runs: Runs,
  carrier: Carrier,
  attributes: Json,
  work: (own: Parameters<typeof telemetryOf>[3]) => unknown,
): Promise<unknown> {
  const { client, options } = runs;
  const run = await runs.of(carrier);
  const phase: Phase = { client, options };
  let isStopped = attributes['kind'] === 'abort';
  const own = {
    set({ outcome, 'tool.call_id': callId }: Json) {
      phase.callId = stringOf(callId) ?? phase.callId;
      if (outcome === 'aborted') isStopped = true;
    },
    event(name: string, { status, 'submission.id': submission }: Json) {
      if (name !== 'pi.durable.submission') return;
      runs.answered(carrier, submission, (span) => {
        if (status === 'done') span.finish();
        else if (isStopped) span.cancel();
        else span.finish(() => ({ failed: 'unanswered' }));
      });
    },
  };
  return client.withIsolationScope(() =>
    phases.run(phase, () =>
      inConversation(run.conversation, () => inside(run.span, () => work(own))),
    ),
  );
}

function callTool(tool: Json, original: AnyFunction, self: unknown, args: unknown[]): unknown {
  const pass = (): unknown => Reflect.apply(original, self, args);
  const phase = phases.getStore();
  if (phase === undefined || !canTrace(phase.client)) return pass();
  const described = toolCall(ORIGIN, {
    name: String(tool['name']),
    description: stringOf(tool['description']),
    id: phase.callId,
    input: args[0],
  });
  const report = (error: unknown): void => {
    const { signal } = objectOf(args[1]);
    if (isAbort(error) || objectOf(signal)['aborted'] === true) return;
    phase.client.captureException(error, { mechanism: { type: ORIGIN, handled: false } });
  };
  const { call, result } = traceModelCall(phase.client, described, phase.options, () => {
    try {
      const made = pass();
      return methodOf(made, 'then') === undefined ? made : observe(made, () => undefined, report);
    } catch (error) {
      attempt(() => {
        report(error);
      });
      throw error;
    }
  });
  return settled(call, result, (value) => {
    const { isError, output } = objectOf(value);
    if (isError === true) call.finish(() => ({ failed: 'Error' }));
    else finishTool(call, output ?? value);
  });
}

function followTools(registry: unknown): void {
  const snapshot = methodOf(registry, 'snapshot')?.call(registry);
  for (const entry of listOf(methodOf(snapshot, 'tools')?.call(snapshot))) {
    const { tool } = objectOf(entry);
    attempt(() => {
      replaceMethod(tool, 'execute', (original, self, args) =>
        callTool(objectOf(tool), original, self, args),
      );
    });
  }
}

function open(
  client: Client | undefined,
  options: GenAiOptions,
  original: AnyFunction,
  self: unknown,
  args: unknown[],
): unknown {
  const pass = (given: unknown[]): unknown => Reflect.apply(original, self, given);
  const [storage, given, context, ...others] = args;
  const { telemetry, registry, onReport } = objectOf(given);
  if (!canTrace(client) || contexts.has(objectOf(telemetry))) return pass(args);
  const runs = new Runs(client, options, context);
  const app = telemetry === undefined ? undefined : objectOf(telemetry);
  const follow = (): void => {
    attempt(() => {
      followTools(registry);
    });
  };
  follow();
  attempt(() => methodOf(registry, 'subscribe')?.call(registry, follow));
  const changed = {
    ...objectOf(given),
    telemetry: telemetryOf(runs, app),
    onReport(report: unknown) {
      attempt(() => {
        const mechanism = { type: ORIGIN, handled: typeof onReport === 'function' };
        client.captureException(objectOf(report)['error'], { mechanism });
      });
      return methodOf(given, 'onReport')?.call(given, report);
    },
  };
  return observe(
    pass([storage, changed, context, ...others]),
    (harness) => {
      runs.harness = harness;
      replaceMethod(harness, 'close', (close, own, from) =>
        observe(
          Reflect.apply(close, own, from),
          () => {
            runs.close();
          },
          () => {
            runs.close();
          },
        ),
      );
    },
    () => undefined,
  );
}

export function piDurableIntegration(options: GenAiOptions = {}): Integration {
  return instrumentation('PiDurable', (client) =>
    onCall('pi-durable.open', (original, self, args) =>
      open(client, options, original, self, args),
    ),
  );
}

/** The `Harness` of `@earendil-works/pi-durable`, instrumented: for an app that bundles the library. */
export function instrumentPiDurable<T extends object>(harness: T, options: GenAiOptions = {}): T {
  const original = methodOf(harness, 'open');
  if (original === undefined) return harness;
  return {
    ...harness,
    open: (...args: unknown[]) => open(currentClient(), options, original, harness, args),
  };
}
