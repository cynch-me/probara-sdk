/**
 * Request mode release health: each request run through the middleware is one session, counted in
 * the bucket of the minute it started as exited, errored (an error was captured and handled) or
 * crashed (an error escaped it).
 */
import {
  createSessionAggregator,
  sessionErrorOf,
  type Client,
  type ProbaraEvent,
  type RequestOutcome,
  type Scope,
} from '@probara/error-core';

/** How often the request sessions counted so far are sent. */
export const SESSION_FLUSH_INTERVAL_MS = 60_000;

export interface RequestSessions {
  start(scope: Scope): void;
  captured(event: ProbaraEvent): void;
  end(scope: Scope): void;
  flush(): void;
}

export function createRequestSessions(client: Client): RequestSessions {
  const aggregator = createSessionAggregator();
  const open = new WeakMap<Scope, { started: number; outcome: RequestOutcome }>();
  return {
    start(scope) {
      open.set(scope, { started: Date.now(), outcome: 'exited' });
    },
    captured(event) {
      const request = open.get(client.isolationScope);
      if (request === undefined) return;
      const error = sessionErrorOf(event);
      if (error === 'crashed') request.outcome = 'crashed';
      else if (error === 'errored' && request.outcome === 'exited') request.outcome = 'errored';
    },
    end(scope) {
      const request = open.get(scope);
      if (request === undefined) return;
      open.delete(scope);
      const user = scope.getUser();
      aggregator.add(request.started, request.outcome, user?.id ?? user?.username);
    },
    flush() {
      client.captureSessionAggregates(aggregator.take());
    },
  };
}
