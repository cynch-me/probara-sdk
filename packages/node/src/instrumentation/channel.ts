/** The work a library publishes by itself through a tracing channel, each a span. */
import { tracingChannel } from 'node:diagnostics_channel';
import type { Client, RecordingSpan, Scope } from '@probara/error-core';
import { currentClient, scopeStorage } from '../sdk.js';
import { recordingClient } from './framework.js';
import { attempt } from './lifecycle.js';

/** What a channel tells of one piece of work: its `result` or `error` once it is over. */
export interface Outcome {
  error?: unknown;
  result?: unknown;
}

export const KEEP_OPEN = Symbol('the span ends later');

/**
 * Follows `channel`: `open` starts the span of what is about to run and `close` ends it. The callback
 * of the work runs in the scope of who started it, not in that of the socket that answered.
 */
export function followChannel(
  client: Client,
  name: string,
  open: (context: object) => RecordingSpan | undefined,
  close: (span: RecordingSpan, context: Outcome) => unknown,
  isRecording: () => boolean = () => recordingClient() === client,
): () => void {
  const channel = tracingChannel<object, object>(name);
  const storage = scopeStorage();
  const spans = new WeakMap<object, RecordingSpan>();
  const callers = new WeakMap<object, Scope>();
  const settle = (context: object): void => {
    const span = spans.get(context);
    if (span === undefined) return;
    spans.delete(context);
    if (attempt(() => close(span, context)) !== KEEP_OPEN) span.end();
  };
  const finish = (context: object): void => {
    if ('result' in context || 'error' in context) settle(context);
  };
  const ignore = (): void => undefined;
  if (storage !== undefined) {
    channel.start.bindStore(storage, (context) => {
      const caller = storage.getStore();
      if (currentClient() === client) callers.set(context, client.scope);
      const span = isRecording() ? attempt(() => open(context)) : undefined;
      if (span === undefined) return caller as Scope;
      spans.set(context, span);
      return client.telemetry.scopes.forkThrough().setActiveSpan(span);
    });
    channel.asyncStart.bindStore(
      storage,
      (context) => (callers.get(context) ?? storage.getStore()) as Scope,
    );
  }
  const listeners = {
    start: ignore,
    end: finish,
    asyncStart: finish,
    asyncEnd: settle,
    error: ignore,
  };
  channel.subscribe(listeners);
  return () => {
    channel.unsubscribe(listeners);
    if (storage === undefined) return;
    channel.start.unbindStore(storage);
    channel.asyncStart.unbindStore(storage);
  };
}
