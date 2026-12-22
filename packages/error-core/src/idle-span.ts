/** Spans that end by themselves once nothing happens in them, such as the load of a page. */
import type { Client } from './client.js';
import { getCurrentClient } from './current.js';
import { NonRecordingSpan, RecordingSpan, STATUS_ERROR, type Span } from './span.js';
import { spanSenderOf } from './span-sender.js';
import { createSpan, startInactiveSpan, type StartSpanOptions } from './tracing.js';

export type IdleSpanFinishReason =
  | 'heartbeatFailed'
  | 'idleTimeout'
  | 'finalTimeout'
  | 'externalFinish'
  | 'cancelled'
  | 'documentHidden'
  | 'interactionInterrupted';

export interface IdleSpanOptions {
  /** How long it waits, with no child open, before it ends: 1000 ms unless given. */
  idleTimeout?: number;
  /** The longest it lasts: 30,000 ms unless given. */
  finalTimeout?: number;
  /** How long it waits for the children open without any news of them: 15,000 ms unless given. */
  childSpanTimeout?: number;
  /** `false` keeps it open until `enableAutoFinish`, or its longest. */
  autoFinish?: boolean;
  /** Called just before it ends, to add the attributes and children only known then. */
  beforeFinish?: (span: Span) => void;
}

export interface IdleSpan {
  readonly span: Span;
  finish(reason?: IdleSpanFinishReason): void;
  /** Lets it end by itself from now on. */
  enableAutoFinish(): void;
}

const DEFAULT_IDLE_TIMEOUT = 1000;
const DEFAULT_FINAL_TIMEOUT = 30_000;
const DEFAULT_CHILD_SPAN_TIMEOUT = 15_000;

function inert(span: Span): IdleSpan {
  return { span, finish: () => undefined, enableAutoFinish: () => undefined };
}

/**
 * Starts a span that is the parent of what starts while it runs, without a callback; its sampling
 * decision holds for the rest of the page's trace.
 */
export function startIdleSpan(options: StartSpanOptions, idle: IdleSpanOptions = {}): IdleSpan {
  const client = getCurrentClient();
  if (client === undefined) return inert(startInactiveSpan(options));
  const { scopes } = client.telemetry;
  const scope = client.isolationScope;
  const { span, propagation } = createSpan(client, { parentSpan: null, ...options }, scope);
  const ofPage = scope.getPropagationContext() === undefined;
  if (span instanceof NonRecordingSpan) {
    if (ofPage) scopes.setDefaultPropagation(propagation);
    return inert(span);
  }
  if (ofPage) scopes.setDefaultPropagation({ ...propagation, sampled: true, decided: true });
  return watched(client, span, idle, () => {
    const page = scopes.propagationOf(scope);
    if (!ofPage || page.traceId !== propagation.traceId) return;
    scopes.setDefaultPropagation({ ...page, dsc: span.trace.freeze() });
  });
}

function watched(
  client: Client,
  span: RecordingSpan,
  idle: IdleSpanOptions,
  onFinished: () => void,
): IdleSpan {
  const { schedule, scopes } = client.telemetry;
  const idleTimeout = idle.idleTimeout ?? DEFAULT_IDLE_TIMEOUT;
  const finalTimeout = idle.finalTimeout ?? DEFAULT_FINAL_TIMEOUT;
  const childSpanTimeout = idle.childSpanTimeout ?? DEFAULT_CHILD_SPAN_TIMEOUT;
  const sender = spanSenderOf(client);
  const open = new Set<RecordingSpan>();
  const children: RecordingSpan[] = [];
  let automatic = idle.autoFinish !== false;
  let reason: IdleSpanFinishReason | undefined;
  let cancelTimer: (() => void) | undefined;

  function finish(given: IdleSpanFinishReason = 'externalFinish'): void {
    reason ??= given;
    span.end();
  }

  /** Waits for silence, or for news of the children still open. */
  function rearm(): void {
    cancelTimer?.();
    cancelTimer = undefined;
    if (!automatic) return;
    const waits = open.size > 0;
    cancelTimer = schedule(
      () => {
        finish(waits ? 'heartbeatFailed' : 'idleTimeout');
      },
      waits ? childSpanTimeout : idleTimeout,
    );
  }

  const release = [
    scopes.holdSpan(span),
    sender.on('start', (child) => {
      if (child === span || child.segment !== span) return;
      open.add(child);
      children.push(child);
      rearm();
    }),
    sender.on('end', (child) => {
      if (open.delete(child)) rearm();
    }),
    schedule(() => {
      finish('finalTimeout');
    }, finalTimeout),
  ];

  span.beforeEnd = (asked) => {
    const why = reason ?? 'externalFinish';
    reason = why;
    try {
      idle.beforeFinish?.(span);
    } catch {
      client.telemetry.options.log?.('beforeFinish of an idle span threw');
    }
    cancelTimer?.();
    for (const stop of release) stop();
    const end = Math.min(asked, span.start + finalTimeout / 1000);
    for (const child of open) {
      child.setStatus({ code: STATUS_ERROR, message: 'cancelled' });
      child.end(end);
    }
    const longest = (finalTimeout + idleTimeout) / 1000;
    let last = children.length === 0 && why !== 'idleTimeout' ? end : span.start;
    let discarded = 0;
    for (const child of children) {
      const childEnd = child.ended ?? end;
      if (child.start > end || childEnd - child.start > longest) {
        sender.discard(child);
        discarded += 1;
      } else {
        last = Math.max(last, childEnd);
      }
    }
    if (why === 'finalTimeout' && span.status.code !== STATUS_ERROR) {
      span.setStatus({ code: STATUS_ERROR, message: 'deadline_exceeded' });
    }
    span.setAttribute('sentry.idle_span_finish_reason', why);
    if (discarded > 0) span.setAttribute('sentry.idle_span_discarded_spans', discarded);
    onFinished();
    return Math.min(end, last);
  };
  rearm();

  return {
    span,
    finish,
    enableAutoFinish() {
      if (automatic || !span.isRecording()) return;
      automatic = true;
      rearm();
    },
  };
}
