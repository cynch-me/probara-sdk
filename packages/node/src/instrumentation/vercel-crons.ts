/** The cron jobs of Vercel, which are requests: each run checks in as the monitor of its path. */
import type { Integration, MonitorConfig } from '@probara/error-core';
import { onServed } from './incoming.js';
import { instrumentation } from './lifecycle.js';

/** A cron job as `vercel.json` declares it. */
export interface VercelCron {
  /** The path of the function, which may carry a query string; the slug of its monitor. */
  path: string;
  /** Its crontab, in UTC. */
  schedule: string;
}

export interface VercelCronsOptions {
  /** The `crons` of `vercel.json`. */
  crons: readonly VercelCron[];
}

/** No function of Vercel runs longer, and its limit is not known here. */
const MAX_RUNTIME_MINUTES = 12 * 60;

const pathnameOf = (path: string): string => path.replace(/[?#].*$/, '');

/** The job that asks for `url`: the one of that very path, or the only one of that pathname. */
function cronOf(crons: readonly VercelCron[], url: string): VercelCron | undefined {
  const same = crons.find(({ path }) => path === url);
  if (same !== undefined) return same;
  const [cron, other] = crons.filter(({ path }) => pathnameOf(path) === pathnameOf(url));
  return other === undefined ? cron : undefined;
}

/**
 * Checks in each run of the cron jobs of Vercel, as the monitor whose slug is the path of the job:
 * `ok` when the function answered with a 2xx status and `error` otherwise. Not on by default: add it
 * to `integrations` with the `crons` of `vercel.json`.
 */
export function vercelCronsIntegration({ crons }: VercelCronsOptions): Integration {
  return instrumentation('VercelCrons', (client) =>
    onServed(client, (request, response, span) => {
      if (request.headers['user-agent']?.includes('vercel-cron') !== true) return;
      const cron = cronOf(crons, request.url ?? '/');
      if (cron === undefined) return;
      const { path: monitorSlug, schedule } = cron;
      const config: MonitorConfig = {
        schedule: { type: 'crontab', value: schedule },
        maxRuntime: MAX_RUNTIME_MINUTES,
      };
      const started = performance.now();
      const checkInId = client.captureCheckIn({ monitorSlug, status: 'in_progress' }, config);
      span?.setAttributes({ 'faas.cron': schedule, 'faas.trigger': 'timer' });
      let answered = false;
      response.once('finish', () => (answered = true));
      response.once('close', () => {
        const { statusCode } = response;
        const status = answered && statusCode >= 200 && statusCode < 300 ? 'ok' : 'error';
        const duration = (performance.now() - started) / 1000;
        client.captureCheckIn({ monitorSlug, status, checkInId, duration }, config);
      });
    }),
  );
}
