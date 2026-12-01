import { describe, expect, it } from 'vitest';
import { REPLAY_EVENT_HEADER, REPLAY_ID_HEADER, parseReplayLinkId } from './index.js';

describe('the replay link headers', () => {
  it('are named as the browser and the server SDKs exchange them', () => {
    expect([REPLAY_ID_HEADER, REPLAY_EVENT_HEADER]).toEqual([
      'probara-replay-id',
      'probara-replay-event',
    ]);
  });

  it('carry 32 lowercase hex characters, and anything else is ignored', () => {
    const id = '0123456789abcdef0123456789abcdef';
    expect(parseReplayLinkId(id)).toBe(id);
    for (const value of [
      id.toUpperCase(),
      `${id}0`,
      id.slice(1),
      ` ${id}`,
      'z'.repeat(32),
      '',
      undefined,
      null,
      [id],
      32,
    ]) {
      expect(parseReplayLinkId(value)).toBeUndefined();
    }
  });
});
