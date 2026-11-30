/**
 * Release health sessions, as Sentry's session protocol: one `session` item per update of a
 * session, counted once on its `init` item, and `sessions` items of request counts per minute.
 */
import { randomUuid } from './ids.js';
import type { ProbaraEvent } from './types.js';

export type SessionStatus = 'ok' | 'exited' | 'crashed' | 'abnormal';

/** A session; `started` and `timestamp` are milliseconds since the epoch. */
export interface Session {
  sid: string;
  /** The opaque id of the user. */
  did?: string;
  /** True only on the first item sent for the session, the one that counts it. */
  init: boolean;
  started: number;
  timestamp: number;
  status: SessionStatus;
  errors: number;
  /** Seconds the session lasted. */
  duration?: number;
}

/** How a request ended, as a session of the request aggregates. */
export type RequestOutcome = 'exited' | 'errored' | 'crashed' | 'abnormal';

/** The requests that started in one minute, for one user or none, by how they ended. */
export interface SessionAggregate {
  /** The minute, as an ISO 8601 date. */
  started: string;
  did?: string;
  exited: number;
  errored: number;
  crashed: number;
  abnormal: number;
}

export interface SessionAttrs {
  release: string;
  environment?: string;
}

/** What `event` does to a session: `crashed` when nothing in the app caught it, `errored` for a caught error. */
export function sessionErrorOf(event: ProbaraEvent): 'crashed' | 'errored' | undefined {
  const values = event.exception?.values;
  if (values === undefined || values.length === 0) return undefined;
  return values.some((value) => value.mechanism?.handled === false) ? 'crashed' : 'errored';
}

export function sessionPayload(session: Session, attrs: SessionAttrs): Record<string, unknown> {
  return {
    sid: session.sid,
    ...(session.did === undefined ? {} : { did: session.did }),
    init: session.init,
    started: new Date(session.started).toISOString(),
    timestamp: new Date(session.timestamp).toISOString(),
    status: session.status,
    errors: session.errors,
    ...(session.duration === undefined ? {} : { duration: session.duration }),
    attrs,
  };
}

export interface SessionTracker {
  /** Starts a new session, and sends it. */
  start(): void;
  /** Updates the session for an event captured: once for its first error, once when it crashes. */
  captured(event: ProbaraEvent): void;
}

export function createSessionTracker(options: {
  send: (session: Session) => void;
  now: () => number;
  did: () => string | undefined;
}): SessionTracker {
  let session: Session | undefined;

  function send(current: Session): void {
    const did = options.did();
    if (did !== undefined) current.did = did;
    options.send({ ...current });
    current.init = false;
  }

  return {
    start() {
      const at = options.now();
      session = {
        sid: randomUuid(),
        init: true,
        started: at,
        timestamp: at,
        status: 'ok',
        errors: 0,
      };
      send(session);
    },
    captured(event) {
      const current = session;
      if (current?.status !== 'ok') return;
      const error = sessionErrorOf(event);
      if (error === undefined) return;
      if (error === 'errored' && current.errors > 0) return;
      current.errors = Math.max(current.errors, 1);
      if (error === 'crashed') current.status = 'crashed';
      current.timestamp = options.now();
      send(current);
    },
  };
}

const MINUTE_MS = 60_000;

export interface SessionAggregator {
  add(started: number, outcome: RequestOutcome, did?: string): void;
  /** The buckets so far, oldest first; they start again empty. */
  take(): SessionAggregate[];
}

export function createSessionAggregator(): SessionAggregator {
  let buckets = new Map<string, SessionAggregate>();
  return {
    add(started, outcome, did) {
      const minute = new Date(Math.floor(started / MINUTE_MS) * MINUTE_MS).toISOString();
      const key = JSON.stringify([minute, did ?? null]);
      let bucket = buckets.get(key);
      if (bucket === undefined) {
        bucket = {
          started: minute,
          ...(did === undefined ? {} : { did }),
          exited: 0,
          errored: 0,
          crashed: 0,
          abnormal: 0,
        };
        buckets.set(key, bucket);
      }
      bucket[outcome] += 1;
    },
    take() {
      const taken = [...buckets.values()].sort((a, b) => a.started.localeCompare(b.started));
      buckets = new Map();
      return taken;
    },
  };
}
