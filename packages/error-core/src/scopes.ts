/** The scopes of a client: the global one, that of the page or request, and the ones forked from it. */
import { newPropagationContext, newSpanId, newTraceId } from './propagation.js';
import type { PropagationContext, TraceContext } from './propagation.js';
import { Scope, type ActiveSpan, type ScopeData } from './scope.js';
import type { ProbaraEvent } from './types.js';

/**
 * Where the current scope lives when the platform runs many things at once (a Node server's
 * requests): `get` hands out the scope of the running task, `run` runs `callback` with `scope`.
 */
export interface ScopeIsolation {
  get(): Scope | undefined;
  run<T>(scope: Scope, callback: () => T): T;
}

export interface Scopes {
  /** Under every other scope. */
  readonly global: Scope;
  now(): Scope;
  isolationOf(scope: Scope): Scope;
  /** A copy of `from`, or of the current scope, in the same page or request. */
  fork(from?: Scope): Scope;
  /** A copy of the current scope for the SDK's own use, such as a span: `update` sees through it. */
  forkThrough(): Scope;
  /** Changes the current scope, and those its copies made for a span were made from. */
  update(change: (scope: Scope) => void): void;
  /** A copy of the current scope that is a page or request of its own. */
  forkIsolation(): Scope;
  run<T>(scope: Scope, callback: () => T): T;
  /** `event` with `scope` added, and the global one under it. */
  applyTo(event: ProbaraEvent, scope: Scope): ProbaraEvent;
  activeSpan(scope: Scope): ActiveSpan | undefined;
  /**
   * Makes `span` the active one of the scopes that set none until the function returned is called,
   * for a platform that cannot tell its tasks apart; with an isolation it does nothing.
   */
  holdSpan(span: ActiveSpan): () => void;
  propagationOf(scope: Scope): PropagationContext;
  /** The trace of a span without parent: a new one each time outside a request, on a server. */
  rootPropagation(scope: Scope): PropagationContext;
  /** The trace of the scopes that set none. */
  setDefaultPropagation(context: PropagationContext): void;
  /**
   * Reads the trace of what is captured outside a span of this SDK from `source`, another tracer,
   * when it names one, until the function returned is called.
   */
  followTrace(source: () => TraceContext | undefined): () => void;
  /** `contexts.trace` of what `scope` captures. */
  traceContext(scope: Scope): TraceContext;
  /** `contexts.trace` of an event, in a new trace each time outside a request, on a server. */
  eventTrace(scope: Scope): TraceContext;
}

export function createScopes(options: {
  initialScope?: ScopeData | undefined;
  isolation?: ScopeIsolation | undefined;
  /** Outside a request, nothing relates one event or root span to the next. */
  separateTraces: boolean;
  random: () => number;
}): Scopes {
  const { isolation } = options;
  const root = new Scope(options.initialScope);
  const isolations = new WeakMap<Scope, Scope>([[root, root]]);
  const outside = new WeakMap<Scope, Scope>();
  const held: ActiveSpan[] = [];
  let followed: (() => TraceContext | undefined) | undefined;
  let current = root;
  let fallback = newPropagationContext(options.random);

  const isolationOf = (scope: Scope): Scope =>
    isolations.get(scope) ?? isolations.get(scopes.now()) ?? root;

  function traceOf(scope: Scope, propagation: () => PropagationContext): TraceContext {
    const span = scopes.activeSpan(scope);
    const context = span?.spanContext();
    if (span !== undefined && context?.traceFlags === 1) {
      return {
        trace_id: context.traceId,
        span_id: context.spanId,
        ...(span.parentSpanId === undefined ? {} : { parent_span_id: span.parentSpanId }),
      };
    }
    const elsewhere = span === undefined ? followed?.() : undefined;
    if (elsewhere !== undefined) return elsewhere;
    const { traceId, spanId, parentSpanId } = propagation();
    return {
      trace_id: traceId,
      span_id: spanId,
      ...(parentSpanId === undefined ? {} : { parent_span_id: parentSpanId }),
    };
  }

  const scopes: Scopes = {
    global: new Scope(),
    now: () => isolation?.get() ?? current,
    isolationOf,
    fork(from = scopes.now()) {
      const forked = from.clone();
      if (isolations.get(from) === from) forked.clearAttributes();
      isolations.set(forked, isolationOf(from));
      return forked;
    },
    forkThrough() {
      const from = scopes.now();
      const forked = scopes.fork(from);
      outside.set(forked, from);
      return forked;
    },
    update(change) {
      let scope: Scope | undefined = scopes.now();
      while (scope !== undefined) {
        change(scope);
        scope = outside.get(scope);
      }
    },
    forkIsolation() {
      const forked = scopes.now().clone();
      forked.setAttributes({
        ...isolationOf(scopes.now()).getAttributes(),
        ...forked.getAttributes(),
      });
      isolations.set(forked, forked);
      return forked;
    },
    run(scope, callback) {
      if (isolation !== undefined) return isolation.run(scope, callback);
      const outer = current;
      current = scope;
      try {
        return callback();
      } finally {
        current = outer;
      }
    },
    applyTo(event, scope) {
      const scoped = scopes.global.applyTo(scope.applyTo(event));
      const level = scope.getLevel();
      return level === undefined ? scoped : { ...scoped, level };
    },
    activeSpan(scope) {
      const span = scope.getActiveSpan();
      return span === undefined ? held.at(-1) : (span ?? undefined);
    },
    holdSpan(span) {
      if (isolation !== undefined) return () => undefined;
      held.push(span);
      return () => {
        const index = held.indexOf(span);
        if (index !== -1) held.splice(index, 1);
      };
    },
    propagationOf: (scope) => scope.getPropagationContext() ?? fallback,
    rootPropagation: (scope) =>
      scope.getPropagationContext() ??
      (options.separateTraces ? newPropagationContext(options.random) : fallback),
    setDefaultPropagation(context) {
      fallback = context;
    },
    followTrace(source) {
      followed = source;
      return () => {
        if (followed === source) followed = undefined;
      };
    },
    traceContext: (scope) => traceOf(scope, () => scopes.propagationOf(scope)),
    eventTrace: (scope) =>
      traceOf(scope, () => {
        const own = scope.getPropagationContext();
        if (own !== undefined || !options.separateTraces) return own ?? fallback;
        return { traceId: newTraceId(), spanId: newSpanId(), sampleRand: 0 };
      }),
  };
  return scopes;
}
