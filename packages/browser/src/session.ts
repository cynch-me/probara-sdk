/**
 * The tab session, kept in `sessionStorage` so it lasts while the tab does and reloads keep it: the
 * tab's id, the id of the replay being recorded (the tab's id until a continuous replay ends), and
 * the continuous replay's progress while one is uploaded. In memory when the storage cannot be
 * used. A duplicated tab copies its storage, so it continues the same replay; the server keeps one
 * copy of each segment id.
 */
import { randomId } from '@probara/error-core';

const STORAGE_KEY = 'probara.session';

const ID = /^[0-9a-f]{32}$/;

/** A continuous replay being uploaded; times are milliseconds since the epoch. */
export interface ContinuousReplay {
  /** The id of the next segment to upload. */
  segment: number;
  startedAt: number;
  /** When the user last did something on the page. */
  activityAt: number;
}

interface Stored {
  id: string;
  replayId: string;
  continuous?: ContinuousReplay;
}

export interface TabSession {
  readonly id: string;
  /** The id of the replay being recorded, which events and requests carry. */
  replayId(): string;
  /** The continuous replay being uploaded; `undefined` while only the rolling buffer is kept. */
  continuous(): ContinuousReplay | undefined;
  /** Starts uploading the current replay continuously, from segment 0. */
  begin(at: number): void;
  /** Records user activity, kept with the next segment. */
  touch(at: number): void;
  /** The id of the next segment, counted as used. */
  nextSegment(): number;
  /** Ends the continuous replay: a new replay id replaces the current one. */
  end(): void;
}

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

function continuousOf(value: unknown): ContinuousReplay | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { segment, startedAt, activityAt } = value as Partial<ContinuousReplay>;
  if (!Number.isInteger(segment) || !isTime(segment) || !isTime(startedAt) || !isTime(activityAt)) {
    return undefined;
  }
  return { segment, startedAt, activityAt };
}

function read(): Stored | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<
      Record<keyof Stored, unknown>
    > | null;
    if (typeof value?.id !== 'string' || !ID.test(value.id)) return null;
    const replayId =
      typeof value.replayId === 'string' && ID.test(value.replayId) ? value.replayId : value.id;
    const continuous = continuousOf(value.continuous);
    return { id: value.id, replayId, ...(continuous === undefined ? {} : { continuous }) };
  } catch {
    return null;
  }
}

function write(stored: Stored): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    return;
  }
}

/** The session of this tab, started now unless one was kept. */
export function tabSession(): TabSession {
  const id = randomId();
  const stored: Stored = read() ?? { id, replayId: id };
  write(stored);
  return {
    id: stored.id,
    replayId: () => stored.replayId,
    continuous: () => (stored.continuous === undefined ? undefined : { ...stored.continuous }),
    begin(at) {
      stored.continuous = { segment: 0, startedAt: at, activityAt: at };
      write(stored);
    },
    touch(at) {
      if (stored.continuous !== undefined) {
        stored.continuous.activityAt = Math.max(stored.continuous.activityAt, at);
      }
    },
    nextSegment() {
      const continuous = stored.continuous;
      if (continuous === undefined) return 0;
      const segment = continuous.segment;
      continuous.segment += 1;
      write(stored);
      return segment;
    },
    end() {
      delete stored.continuous;
      stored.replayId = randomId();
      write(stored);
    },
  };
}
