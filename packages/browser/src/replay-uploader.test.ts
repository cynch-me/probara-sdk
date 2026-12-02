import { describe, expect, it } from 'vitest';
import type { ReplaySegment, ReplaySegmentOutcome } from '@probara/error-core';
import { createReplayUploader } from './replay-uploader.js';
import type { ContinuousReplay, TabSession } from './session.js';

function fakeSession(): TabSession & { ids: string[] } {
  let replayId = 'a'.repeat(32);
  let continuous: ContinuousReplay | undefined;
  const ids = [replayId];
  return {
    id: 'f'.repeat(32),
    ids,
    replayId: () => replayId,
    continuous: () => (continuous === undefined ? undefined : { ...continuous }),
    begin(at) {
      continuous = { segment: 0, startedAt: at, activityAt: at };
    },
    touch(at) {
      if (continuous) continuous.activityAt = Math.max(continuous.activityAt, at);
    },
    nextSegment() {
      if (!continuous) return 0;
      const s = continuous.segment;
      continuous.segment += 1;
      return s;
    },
    end() {
      continuous = undefined;
      replayId = 'b'.repeat(32);
      ids.push(replayId);
    },
  };
}

const plain = (event: { type: number; timestamp: number; data: unknown }) => ({
  type: event.type,
  timestamp: event.timestamp,
  data: event.data,
});

function fakeCapture(now: () => number) {
  let seq = 0;
  const events: { type: number; timestamp: number; data: unknown; sequence: number }[] = [];
  const push = (type: number) => {
    seq += 1;
    events.push({ type, timestamp: now(), data: {}, sequence: seq });
  };
  push(4);
  push(2);
  push(3);
  return {
    push,
    capture: {
      snapshot: () => ({
        events: events.map(plain),
        console: [],
        network: [],
        userEvents: [],
        sequence: seq,
      }),
      replaySince: (since: number) => ({
        events: events.filter((e) => e.sequence > since).map(plain),
        sequence: seq,
        gap: false,
      }),
      checkout: () => {
        push(4);
        push(2);
      },
    },
  };
}

describe('the replay uploader', () => {
  function setup(answers: ReplaySegmentOutcome[]) {
    let t = 1_000_000;
    const session = fakeSession();
    const cap = fakeCapture(() => t);
    const sent: [number, string | null][] = [];
    const uploader = createReplayUploader({
      session,
      capture: () => cap.capture as never,
      send: (segment: ReplaySegment) => {
        sent.push([segment.segmentId, segment.eventId ?? null]);
        return Promise.resolve(answers.shift() ?? 'continue');
      },
      now: () => t,
    });
    const tick = async () => {
      t += 5000;
      cap.push(3);
      uploader.upload(false);
      await uploader.idle();
    };
    return { session, sent, uploader, tick };
  }

  it('sends segment 0 again, with the event the server asked the replay for, when it could not be sent', async () => {
    const { session, sent, uploader, tick } = setup(['failed']);
    uploader.begin('e'.repeat(32));
    await uploader.idle();
    await tick();
    await tick();
    expect(sent).toEqual([
      [0, 'e'.repeat(32)],
      [0, 'e'.repeat(32)],
      [1, null],
    ]);
    expect(uploader.continuous()).toBe(true);
    expect(session.ids).toEqual(['a'.repeat(32)]);
  });

  it('gives the replay up after segment 0 failed three times: a new replay id, back to the rolling buffer', async () => {
    const { session, sent, uploader, tick } = setup(['failed', 'failed', 'failed']);
    uploader.begin('e'.repeat(32));
    await uploader.idle();
    await tick();
    await tick();
    await tick();
    expect(sent).toEqual([
      [0, 'e'.repeat(32)],
      [0, 'e'.repeat(32)],
      [0, 'e'.repeat(32)],
    ]);
    expect(uploader.continuous()).toBe(false);
    expect(session.ids).toEqual(['a'.repeat(32), 'b'.repeat(32)]);
  });
});
