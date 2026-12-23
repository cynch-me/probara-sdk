import { randomId } from '@probara/error-core';

const STORAGE_KEY = 'probara.replay';
const ID = /^[0-9a-f]{32}$/;
const EXPIRES_AFTER_MS = 900_000;

export type ReplaySampled = 'session' | 'buffer' | false;

export interface ReplaySession {
  readonly id: string;
  readonly sampled: ReplaySampled;
  started: number;
  activity: number;
  segment: number;
}

export function newSession(sampled: ReplaySampled, started: number, now: number): ReplaySession {
  return { id: randomId(), sampled, started, activity: now, segment: 0 };
}

export function isExpired(session: ReplaySession, now: number, maxDuration: number): boolean {
  return now - session.activity > EXPIRES_AFTER_MS || now - session.started > maxDuration;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function storedSession(): ReplaySession | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<
      Record<keyof ReplaySession, unknown>
    > | null;
    const { id, sampled, started, activity, segment } = value ?? {};
    if (typeof id !== 'string' || !ID.test(id)) return undefined;
    if (sampled !== 'session' && sampled !== 'buffer' && sampled !== false) return undefined;
    if (!isCount(started) || !isCount(activity) || !isCount(segment)) return undefined;
    return { id, sampled, started, activity, segment };
  } catch {
    return undefined;
  }
}

export function storeSession(session: ReplaySession | undefined): void {
  try {
    if (session === undefined) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    return;
  }
}
