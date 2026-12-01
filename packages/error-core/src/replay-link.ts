/**
 * The link between a server error and the replay of the browser that made the request: the browser
 * sends its replay id to the app's server, and the server answers with the id of the event it sent.
 */

/** The request header the browser adds and `@probara/node` reads: the replay id of the tab. */
export const REPLAY_ID_HEADER = 'probara-replay-id';

/** The response header `@probara/node` adds: the id of the event the request sent. */
export const REPLAY_EVENT_HEADER = 'probara-replay-event';

const LINK_ID = /^[0-9a-f]{32}$/;

/** A replay id or event id from those headers: 32 lowercase hex characters, or `undefined`. */
export function parseReplayLinkId(value: unknown): string | undefined {
  return typeof value === 'string' && LINK_ID.test(value) ? value : undefined;
}
