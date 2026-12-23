/**
 * Request mode release health: each request run through the middleware is one session, counted in
 * the bucket of the minute it started as exited, errored (an error was captured and handled) or
 * crashed (an error escaped it). A process that serves none, such as a script, is itself a session.
 */
import {
  createSessionAggregator,
  randomUuid,
  sessionErrorOf,
  type Client,
  type ProbaraEvent,
  type RequestOutcome,
  type Scope,
  type Session,
} from '@probara/error-core';

/** How often the request sessions counted so far are sent. */
export const SESSION_FLUSH_INTERVAL_MS = 60_000;

export interface RequestSessions {
  start(scope: Scope): void;
  captured(event: ProbaraEvent): void;
  end(scope: Scope): void;
  flush(): void;
  /** Ends the session of the process, when it served no request. */
  endProcess(): void;
}

interface ProcessSession {
  captured(event: ProbaraEvent): void;
  end(): void;
  /** Leaves the rest to the sessions of the requests: ends it when it was sent, else forgets it. */
  giveWay(): void;
}

/** One session for the whole process, sent with its first error or once it ends. */
function createProcessSession(client: Client): ProcessSession {
  const started = Date.now();
  let isOver = false;
  const session: Session = {
    sid: randomUuid(),
    init: true,
    started,
    timestamp: started,
    status: 'ok',
    errors: 0,
  };
  const send = (): void => {
    const user = client.isolationScope.getUser();
    const did = user?.id ?? user?.username;
    session.timestamp = Date.now();
    client.captureSession({ ...session, ...(did === undefined ? {} : { did }) });
    session.init = false;
  };
  const end = (): void => {
    if (isOver) return;
    isOver = true;
    session.status = 'exited';
    session.duration = (Date.now() - started) / 1000;
    send();
  };
  return {
    captured(event) {
      const error = sessionErrorOf(event);
      if (isOver || error === undefined || (error === 'errored' && session.errors > 0)) return;
      session.errors = 1;
      if (error === 'crashed') {
        session.status = 'crashed';
        isOver = true;
      }
      send();
    },
    end,
    giveWay() {
      if (!session.init) end();
    },
  };
}

export function createRequestSessions(client: Client, followsProcess = false): RequestSessions {
  const aggregator = createSessionAggregator();
  let ofProcess = followsProcess ? createProcessSession(client) : undefined;
  const open = new WeakMap<Scope, { started: number; outcome: RequestOutcome }>();
  return {
    start(scope) {
      ofProcess?.giveWay();
      ofProcess = undefined;
      open.set(scope, { started: Date.now(), outcome: 'exited' });
    },
    captured(event) {
      const request = open.get(client.isolationScope);
      if (request === undefined) {
        ofProcess?.captured(event);
        return;
      }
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
    endProcess() {
      ofProcess?.end();
    },
  };
}
