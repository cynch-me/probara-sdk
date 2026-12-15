/**
 * The check-ins of `probara monitors run`: Sentry's `check_in` envelope item, sent to the error
 * ingest of the project a DSN names, as the error monitoring SDKs send it.
 */
import { randomBytes } from 'node:crypto';

export type IntervalUnit = 'year' | 'month' | 'week' | 'day' | 'hour' | 'minute';

export const INTERVAL_UNITS: readonly IntervalUnit[] = [
  'year',
  'month',
  'week',
  'day',
  'hour',
  'minute',
];

export type MonitorSchedule =
  { type: 'crontab'; value: string } | { type: 'interval'; value: number; unit: IntervalUnit };

export interface MonitorConfigPayload {
  schedule: MonitorSchedule;
  checkin_margin?: number;
  max_runtime?: number;
  timezone?: string;
  failure_issue_threshold?: number;
  recovery_threshold?: number;
}

export interface CheckInPayload {
  check_in_id: string;
  monitor_slug: string;
  status: 'in_progress' | 'ok' | 'error';
  environment: string;
  duration?: number;
  monitor_config?: MonitorConfigPayload;
}

export interface IngestTarget {
  url: string;
  key: string;
}

const DSN = /^(https?):\/\/([^@/\s?#]+)@([^/\s?#@]+)(\/[^\s?#]*)?$/i;
const TRAILING_PROJECT_ID = /\/\d+$/;

/** The envelope endpoint of `dsn` and its public key; `undefined` when it is not a DSN. */
export function ingestTargetOf(dsn: string): IngestTarget | undefined {
  const match = DSN.exec(dsn.trim());
  if (match === null) return undefined;
  const [, scheme = '', key = '', host = '', path = ''] = match;
  const base = path.replace(/\/+$/, '').replace(TRAILING_PROJECT_ID, '');
  return {
    key,
    url: `${scheme.toLowerCase()}://${host}${base}/api/v1/public/errors/envelope?key=${encodeURIComponent(key)}`,
  };
}

/** A new `check_in_id`: 32 lowercase hex characters, as the SDKs make them. */
export function newCheckInId(): string {
  return randomBytes(16).toString('hex');
}

/** The body of an envelope holding the one check-in `payload`. */
export function checkInEnvelope(
  payload: CheckInPayload,
  sdk: { name: string; version: string },
  sentAt: Date,
): string {
  const item = JSON.stringify(payload);
  return [
    JSON.stringify({ sent_at: sentAt.toISOString(), sdk }),
    JSON.stringify({ type: 'check_in', length: Buffer.byteLength(item) }),
    item,
  ].join('\n');
}
