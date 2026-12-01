import type { CaptureRecord, CaptureReplayEvent, CaptureSnapshot } from '@probara/vis-capture';

const CUSTOM_EVENT = 5;

type StreamEntry =
  | CaptureSnapshot['console'][number]
  | CaptureSnapshot['network'][number]
  | CaptureSnapshot['userEvents'][number];

export type ReplayStreamTag = 'probara.console' | 'probara.network' | 'probara.events';

export interface ReplayStreamLine extends CaptureReplayEvent {
  type: typeof CUSTOM_EVENT;
  data: { tag: ReplayStreamTag; payload: StreamEntry };
}

export type ReplayLine = CaptureReplayEvent | ReplayStreamLine;

const TAG_OF: Record<CaptureRecord['stream'], ReplayStreamTag> = {
  console: 'probara.console',
  network: 'probara.network',
  events: 'probara.events',
};

/** The replay events and the stream records, as tagged custom events, merged by timestamp. */
export function segmentLines(
  events: readonly CaptureReplayEvent[],
  records: readonly CaptureRecord[],
): ReplayLine[] {
  const tagged = records.map((record): ReplayStreamLine => ({
    type: CUSTOM_EVENT,
    timestamp: record.entry.ts,
    data: { tag: TAG_OF[record.stream], payload: record.entry },
  }));
  return [...events, ...tagged].sort((a, b) => a.timestamp - b.timestamp);
}

export function replayLines(snapshot: CaptureSnapshot): ReplayLine[] {
  if (snapshot.events.length === 0) return [];
  return segmentLines(snapshot.events, [
    ...snapshot.console.map((entry): CaptureRecord => ({ stream: 'console', entry })),
    ...snapshot.network.map((entry): CaptureRecord => ({ stream: 'network', entry })),
    ...snapshot.userEvents.map((entry): CaptureRecord => ({ stream: 'events', entry })),
  ]);
}
