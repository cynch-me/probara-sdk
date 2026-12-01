/**
 * The replay of the browser that made a request: the replay id the browser sends is stored on the
 * request's events, and the response names the first event of the request that was sent, so the
 * browser can offer its replay for it.
 */
import { REPLAY_EVENT_HEADER, parseReplayLinkId, type Scope } from '@probara/error-core';

/** The response header that lets a cross-origin page read `probara-replay-event`. */
export const EXPOSE_HEADERS = 'access-control-expose-headers';

const answers = new WeakMap<Scope, (eventId: string) => void>();

/**
 * Sets `contexts.replay` of the request's scope from the `probara-replay-id` header, and calls
 * `answer` with the id of the first event of the request that is sent. Nothing unless valid.
 */
export function linkReplay(scope: Scope, header: unknown, answer: (eventId: string) => void): void {
  const replayId = parseReplayLinkId(header);
  if (replayId === undefined) return;
  scope.setContext('replay', { replay_id: replayId });
  answers.set(scope, (eventId) => {
    answers.delete(scope);
    answer(eventId);
  });
}

/** An event of the request whose isolation scope is `scope` was sent. */
export function replayEventSent(eventId: string, scope: Scope): void {
  answers.get(scope)?.(eventId);
}

/** `Access-Control-Expose-Headers` from `current`, with `probara-replay-event` added. */
export function exposedHeaders(current: unknown): string {
  const text = Array.isArray(current)
    ? current.join(',')
    : typeof current === 'string'
      ? current
      : '';
  const names = text
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (!names.some((name) => name.toLowerCase() === REPLAY_EVENT_HEADER)) {
    names.push(REPLAY_EVENT_HEADER);
  }
  return names.join(', ');
}

interface HeaderTarget {
  headersSent: boolean;
  getHeader(name: string): unknown;
  setHeader(name: string, value: string): unknown;
}

function isHeaderTarget(target: unknown): target is HeaderTarget {
  return (
    typeof target === 'object' &&
    target !== null &&
    typeof (target as { setHeader?: unknown }).setHeader === 'function' &&
    typeof (target as { getHeader?: unknown }).getHeader === 'function'
  );
}

/** Names `eventId` on a Node response whose headers were not sent yet. */
export function answerResponse(response: unknown, eventId: string): void {
  if (!isHeaderTarget(response) || response.headersSent) return;
  response.setHeader(REPLAY_EVENT_HEADER, eventId);
  response.setHeader(EXPOSE_HEADERS, exposedHeaders(response.getHeader(EXPOSE_HEADERS)));
}

/** Names `eventId` on fetch API response headers. */
export function answerHeaders(headers: Headers, eventId: string): void {
  headers.set(REPLAY_EVENT_HEADER, eventId);
  headers.set(EXPOSE_HEADERS, exposedHeaders(headers.get(EXPOSE_HEADERS)));
}
