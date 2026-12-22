/**
 * Eve: its model calls are recorded by `vercelAiIntegration`, and these give them the id of the
 * session, which it does not pass on.
 */
import { init, type NodeOptions } from '../../sdk.js';
import { setConversationId } from './conversation.js';

/** What eve gives a hook: only what is read. */
export interface EveHookContext {
  session: { id: string };
}

export interface EveConversationHookOptions {
  /** The conversation of what runs: the id of the session unless given. */
  getConversationId?: (context: EveHookContext) => string | null | undefined;
}

/** What `defineHook` of eve takes: what to run when a turn starts, and each of its steps. */
export interface EveHooks {
  events: {
    'turn.started': (event: unknown, context: EveHookContext) => void;
    'step.started': (event: unknown, context: EveHookContext) => void;
  };
}

function followSession(options: EveConversationHookOptions, context: EveHookContext): void {
  const { getConversationId = ({ session }: EveHookContext) => session.id } = options;
  setConversationId(getConversationId(context) ?? null);
}

/**
 * A hook of eve that groups the turns of a session in one conversation:
 *
 * ```ts
 * // agent/hooks/probara.ts
 * export default defineHook(Probara.eveConversationHook());
 * ```
 */
export function eveConversationHook(settings?: EveConversationHookOptions): EveHooks {
  const follow = (_event: unknown, context: EveHookContext): void => {
    followSession(settings ?? {}, context);
  };
  // A turn that waited for an approval goes on in another request, which only tells of its steps.
  return { events: { 'turn.started': follow, 'step.started': follow } };
}

/** What eve is told to record of a model call. */
export interface EveTracePolicy {
  emit: boolean;
  recordInputs: boolean;
  recordOutputs: boolean;
}

/** Eve tells all of its model calls to the SDK, which leaves out what it was not asked to send. */
export function eveTracePolicy(): EveTracePolicy {
  const isTold = true;
  return { recordInputs: isTold, recordOutputs: isTold, emit: isTold };
}

export interface EveInstrumentationOptions extends NodeOptions, EveConversationHookOptions {}

/** The provider `defineInstrumentation` of eve takes. */
export interface EveInstrumentation {
  setup(): void;
  tracePolicy: typeof eveTracePolicy;
  events: {
    'turn.started': (event: { sessionId: string }) => void;
    'step.attempt.started': (event: { scope: { sessionId: string } }) => void;
    'model.started': (event: { scope: { sessionId: string } }) => void;
  };
}

/**
 * Starts the SDK with an agent of eve and groups the turns of a session in one conversation:
 *
 * ```ts
 * // agent/instrumentation/probara.ts
 * export default defineInstrumentation(Probara.eveInstrumentation({ dsn }));
 * ```
 */
export function eveInstrumentation(options: EveInstrumentationOptions = {}): EveInstrumentation {
  const follow = (id: string): void => {
    followSession(options, { session: { id } });
  };
  const step = ({ scope }: { scope: { sessionId: string } }): void => {
    follow(scope.sessionId);
  };
  return {
    setup() {
      init(options);
    },
    tracePolicy: eveTracePolicy,
    events: {
      'turn.started': ({ sessionId }) => {
        follow(sessionId);
      },
      'step.attempt.started': step,
      'model.started': step,
    },
  };
}
