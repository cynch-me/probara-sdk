/**
 * The continuous replay: once the server asks for the replay of an event, segment 0 uploads the
 * rolling buffer of the last minute, from a full snapshot, then every few seconds a segment carries
 * what was recorded since the last one, with the console, requests and user events of that time.
 * Its progress lives in the tab session, so a reload continues the same replay from a new full
 * snapshot. It ends after `REPLAY_MAX_DURATION_MS`, after `REPLAY_IDLE_MS` without user
 * activity, or when the server answers `stop`; a new replay id then starts a new rolling buffer.
 */
import type { ReplaySegment, ReplaySegmentOutcome } from '@probara/error-core';
import {
  gzipNdjson,
  type CaptureRecord,
  type CaptureReplayEvent,
  type SharedCapture,
} from '@probara/vis-capture';
import { replayLines, segmentLines, type ReplayLine } from './replay-payload.js';
import type { TabSession } from './session.js';

/** How far back segment 0 reaches, at least. */
export const REPLAY_LOOKBACK_MS = 60_000;

/** How often a segment of what was recorded since the last one is uploaded. */
export const REPLAY_SEGMENT_INTERVAL_MS = 5000;

/** A continuous replay ends this long after it started. */
export const REPLAY_MAX_DURATION_MS = 60 * 60_000;

/** A continuous replay ends after this long without user activity. */
export const REPLAY_IDLE_MS = 15 * 60_000;

/** The most NDJSON characters one segment carries; more are split into several segments. */
export const REPLAY_SEGMENT_MAX_CHARS = 4 * 1024 * 1024;

/** How many times segment 0 is sent before the replay is given up: without it, no later one is kept. */
const MAX_OPENING_ATTEMPTS = 3;

/** The stream records kept for the next segment at most; the oldest go first. */
const MAX_PENDING_RECORDS = 2000;

const META_EVENT = 4;
const FULL_SNAPSHOT_EVENT = 2;

export interface ReplayUploader {
  /** The server asked for the replay of `eventId`: uploads segment 0, then goes on. */
  begin(eventId: string): void;
  continuous(): boolean;
  /** Ends the continuous replay a reload kept once it is over, before anything reads its id. */
  resume(): void;
  /** Uploads what was recorded since the last segment; `persist` keeps it for a retry if it fails. */
  upload(persist: boolean): void;
  /** Sees each record of the shared capture: kept for the next segment, user events as activity. */
  record(record: CaptureRecord): void;
  /** Resolves once the segments asked for so far were sent or dropped. */
  idle(): Promise<void>;
}

export interface ReplayUploaderOptions {
  session: TabSession;
  capture: () => SharedCapture | undefined;
  send: (segment: ReplaySegment, persist: boolean) => Promise<ReplaySegmentOutcome>;
  now: () => number;
}

interface Chunk {
  lines: ReplayLine[];
  size: number;
}

/**
 * `lines` in chunks of at most `REPLAY_SEGMENT_MAX_CHARS`, split between events: a meta event stays
 * with the full snapshot that follows it, and a line larger than the limit goes alone.
 */
function chunkLines(lines: readonly ReplayLine[], maxChars: number): ReplayLine[][] {
  const chunks: Chunk[] = [];
  let current: Chunk = { lines: [], size: 0 };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as ReplayLine;
    const next = lines[index + 1];
    const group =
      line.type === META_EVENT && next?.type === FULL_SNAPSHOT_EVENT ? [line, next] : [line];
    const size = group.reduce((sum, part) => sum + JSON.stringify(part).length + 1, 0);
    if (current.lines.length > 0 && current.size + size > maxChars) {
      chunks.push(current);
      current = { lines: [], size: 0 };
    }
    current.lines.push(...group);
    current.size += size;
    index += group.length - 1;
  }
  if (current.lines.length > 0) chunks.push(current);
  return chunks.map((chunk) => chunk.lines);
}

/** The events from the last meta event on; empty when there is none. */
function fromLastSnapshot(events: readonly CaptureReplayEvent[]): CaptureReplayEvent[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.type === META_EVENT) return events.slice(index);
  }
  return [];
}

export function createReplayUploader(options: ReplayUploaderOptions): ReplayUploader {
  const { session, send, now } = options;
  let sequence = 0;
  let needsSnapshot = true;
  let pending: CaptureRecord[] = [];
  let queue: Promise<void> = Promise.resolve();
  /** The event segment 0 is for, until the server stored it. */
  let opening: { eventId: string; attempts: number } | undefined;

  function enqueue(work: () => Promise<void>): void {
    queue = queue.then(work).catch(() => undefined);
  }

  function end(): void {
    session.end();
    opening = undefined;
    sequence = 0;
    needsSnapshot = true;
    pending = [];
  }

  function expired(at: number): boolean {
    const state = session.continuous();
    return (
      state !== undefined &&
      (at - state.startedAt >= REPLAY_MAX_DURATION_MS || at - state.activityAt >= REPLAY_IDLE_MS)
    );
  }

  async function sendLines(lines: readonly ReplayLine[], persist: boolean, eventId?: string) {
    for (const chunk of chunkLines(lines, REPLAY_SEGMENT_MAX_CHARS)) {
      if (session.continuous() === undefined) return;
      const first = chunk[0];
      const last = chunk.at(-1);
      if (first === undefined || last === undefined) continue;
      const segmentId = session.nextSegment();
      const outcome = await send(
        {
          replayId: session.replayId(),
          segmentId,
          ...(segmentId === 0 && eventId !== undefined ? { eventId } : {}),
          start: first.timestamp,
          end: last.timestamp,
          payload: await gzipNdjson(chunk),
        },
        persist,
      );
      if (outcome === 'stop') {
        end();
        return;
      }
      if (outcome === 'failed') {
        needsSnapshot = true;
        if (segmentId === 0 && opening !== undefined && opening.attempts >= MAX_OPENING_ATTEMPTS) {
          end();
        }
        return;
      }
      if (segmentId === 0) opening = undefined;
    }
  }

  /** Sends segment 0, from the rolling buffer, again until the server stored it. */
  async function first(eventId: string, attempts: number): Promise<void> {
    const capture = options.capture();
    const held = capture?.snapshot({ lookbackMs: REPLAY_LOOKBACK_MS }) ?? null;
    if (held === null) return;
    const lines = replayLines(held);
    if (lines.length === 0) return;
    session.begin(session.continuous()?.startedAt ?? now());
    opening = { eventId, attempts };
    pending = [];
    sequence = held.sequence ?? 0;
    needsSnapshot = false;
    await sendLines(lines, false, eventId);
    if (held.sequence === undefined || capture?.replaySince === undefined) end();
  }

  function since(capture: SharedCapture): CaptureReplayEvent[] | null {
    const read = capture.replaySince?.(sequence) ?? null;
    if (read === null) return null;
    sequence = read.sequence;
    if (!needsSnapshot && !read.gap) return read.events;
    if (read.events[0]?.type === META_EVENT) return read.events;
    capture.checkout?.();
    const after = capture.replaySince?.(sequence) ?? null;
    if (after === null) return null;
    sequence = after.sequence;
    return fromLastSnapshot([...read.events, ...after.events]);
  }

  async function next(persist: boolean): Promise<void> {
    if (session.continuous() === undefined) return;
    if (expired(now())) {
      end();
      return;
    }
    if (opening !== undefined) {
      await first(opening.eventId, opening.attempts + 1);
      return;
    }
    const capture = options.capture();
    if (capture === undefined) return;
    const events = since(capture);
    if (events === null) return;
    if (needsSnapshot && events.length === 0) {
      pending = [];
      return;
    }
    const records = pending;
    pending = [];
    if (events.length === 0 && records.length === 0) return;
    needsSnapshot = false;
    await sendLines(segmentLines(events, records), persist);
  }

  return {
    begin(eventId) {
      if (session.continuous() !== undefined) return;
      enqueue(() => (session.continuous() === undefined ? first(eventId, 1) : Promise.resolve()));
    },
    continuous: () => session.continuous() !== undefined,
    resume() {
      if (expired(now())) end();
    },
    upload(persist) {
      if (session.continuous() === undefined) return;
      enqueue(() => next(persist));
    },
    record(record) {
      if (session.continuous() === undefined) return;
      if (record.stream === 'events') session.touch(record.entry.ts);
      pending.push(record);
      if (pending.length > MAX_PENDING_RECORDS) pending.shift();
    },
    idle: async () => {
      let current: Promise<void>;
      do {
        current = queue;
        await current;
      } while (current !== queue);
    },
  };
}
