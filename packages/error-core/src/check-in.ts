/**
 * Cron monitoring check-ins, as Sentry's `check_in` envelope item: a job says it started
 * (`in_progress`) and how it ended (`ok`, `error`), under one `check_in_id`, and may create or
 * update its monitor with `monitor_config`.
 */
import type { TraceContext } from './propagation.js';

export interface CrontabSchedule {
  type: 'crontab';
  /** Five fields, such as `0 9 * * 1-5`, or a nickname such as `@daily`. */
  value: string;
}

export type IntervalUnit = 'year' | 'month' | 'week' | 'day' | 'hour' | 'minute';

export interface IntervalSchedule {
  type: 'interval';
  value: number;
  unit: IntervalUnit;
}

export type MonitorSchedule = CrontabSchedule | IntervalSchedule;

/** The monitor a check-in creates or updates. Times are minutes. */
export interface MonitorConfig {
  schedule: MonitorSchedule;
  /** Minutes after the expected time before a check-in counts as missed. */
  checkinMargin?: number;
  /** Minutes a check-in may stay `in_progress` before it times out. */
  maxRuntime?: number;
  /** An IANA time zone, such as `Europe/Madrid`, the crontab is read in. */
  timezone?: string;
  /** Consecutive failed check-ins before an issue opens. */
  failureIssueThreshold?: number;
  /** Consecutive ok check-ins before the issue resolves. */
  recoveryThreshold?: number;
  /** `withMonitor` runs its callback in a new trace; never sent. */
  isolateTrace?: boolean;
}

export type CheckInStatus = 'in_progress' | 'ok' | 'error';

/** A job that only says it ran, without an `in_progress` first. */
export interface HeartbeatCheckIn {
  monitorSlug: string;
  status: 'ok' | 'error';
}

export interface InProgressCheckIn {
  monitorSlug: string;
  status: 'in_progress';
}

/** Closes the `in_progress` check-in `checkInId`; `duration` is in seconds. */
export interface FinishedCheckIn {
  monitorSlug: string;
  status: 'ok' | 'error';
  checkInId: string;
  duration?: number;
}

export type CheckIn = HeartbeatCheckIn | InProgressCheckIn | FinishedCheckIn;

export interface CheckInPayload {
  check_in_id: string;
  monitor_slug: string;
  status: CheckInStatus;
  duration?: number;
  release?: string;
  environment?: string;
  monitor_config?: {
    schedule: MonitorSchedule;
    checkin_margin?: number;
    max_runtime?: number;
    timezone?: string;
    failure_issue_threshold?: number;
    recovery_threshold?: number;
  };
  contexts?: { trace: TraceContext };
}

export function checkInIdOf(checkIn: CheckIn): string | undefined {
  return 'checkInId' in checkIn && checkIn.checkInId !== '' ? checkIn.checkInId : undefined;
}

type Loose<T> = { [K in keyof T]-?: T[K] | undefined };

function defined<T extends object>(record: Loose<T>): T {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T;
}

type MonitorConfigPayload = NonNullable<CheckInPayload['monitor_config']>;

export function checkInPayload(
  checkIn: CheckIn,
  checkInId: string,
  attrs: {
    release?: string | undefined;
    environment?: string | undefined;
    trace?: TraceContext | undefined;
  },
  monitorConfig?: MonitorConfig,
): CheckInPayload {
  return defined<CheckInPayload>({
    check_in_id: checkInId,
    monitor_slug: checkIn.monitorSlug,
    status: checkIn.status,
    duration: 'duration' in checkIn ? checkIn.duration : undefined,
    release: attrs.release,
    environment: attrs.environment,
    monitor_config:
      monitorConfig === undefined
        ? undefined
        : defined<MonitorConfigPayload>({
            schedule: monitorConfig.schedule,
            checkin_margin: monitorConfig.checkinMargin,
            max_runtime: monitorConfig.maxRuntime,
            timezone: monitorConfig.timezone,
            failure_issue_threshold: monitorConfig.failureIssueThreshold,
            recovery_threshold: monitorConfig.recoveryThreshold,
          }),
    contexts: attrs.trace === undefined ? undefined : { trace: attrs.trace },
  });
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}
