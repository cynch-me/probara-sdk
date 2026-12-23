/** What every instrumentation shares: when it stops, and that its failures never reach the app. */
import {
  RecordingSpan,
  getActiveSpan,
  getRootSpan,
  type Client,
  type Integration,
  type Span,
} from '@probara/error-core';

const stops = new WeakMap<Client, (() => void)[]>();

/** An integration whose `start` runs with the client and returns what undoes it on `close`. */
export function instrumentation(name: string, start: (client: Client) => () => void): Integration {
  return {
    name,
    setup(client) {
      const known = stops.get(client) ?? [];
      stops.set(client, known);
      known.push(start(client));
    },
  };
}

/** Undoes what the integrations of `client` started. */
export function stopInstrumentation(client: Client): void {
  for (const stop of stops.get(client)?.splice(0) ?? []) attempt(stop);
}

/** What `read` returns, or nothing when it throws: an instrumentation never breaks the app. */
export function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** `context` without what is not known, which an event would tell as `[undefined]`. */
export function known(context: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(context).filter(([, value]) => value !== undefined));
}

const servedSpans = new WeakSet<Span>();

/** Says that `span` is the segment of a request being served. */
export function markServerSpan(span: Span): void {
  servedSpans.add(span);
}

/** The recorded segment of the request being served, when there is one. */
export function serverSpan(): RecordingSpan | undefined {
  const active = getActiveSpan();
  const root = active === undefined ? undefined : getRootSpan(active);
  return root instanceof RecordingSpan && servedSpans.has(root) ? root : undefined;
}
