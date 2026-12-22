/** The marks and measures the page makes, as spans. */
import { matches, type Attributes, type Integration, type Pattern } from '@probara/error-core';
import { listenToPage } from '../page-listeners.js';
import { pageTracingOf } from './browser-tracing.js';
import { attempt, navigationEntry, timedChild } from './timing.js';

const DETAIL = 'sentry.browser.measure.detail';

type UserEntry = PerformanceEntry & { detail?: unknown };

function primitive(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return value === undefined || value === null ? undefined : attempt(() => JSON.stringify(value));
}

function detailAttributes(detail: unknown): Attributes {
  if (typeof detail !== 'object' || detail === null) return { [DETAIL]: primitive(detail) };
  return Object.fromEntries(
    Object.entries(detail).map(([key, value]) => [`${DETAIL}.${key}`, primitive(value)]),
  );
}

/** React measures each component it renders for the browser's own tools. */
function isReactTrack({ name, detail }: UserEntry): boolean {
  const track = (detail as { devtools?: { track?: unknown } } | null | undefined)?.devtools?.track;
  return name.startsWith('\u200b') || (typeof track === 'string' && track.includes('⚛'));
}

/**
 * Records `performance.mark` and `performance.measure` in the page load or navigation they were made
 * in, but those whose name `ignore` matches. Needs `browserTracingIntegration`.
 */
export function userTimingIntegration({
  ignore = [],
}: { ignore?: readonly Pattern[] } = {}): Integration {
  return {
    name: 'UserTiming',
    setup(client) {
      listenToPage(client, {
        start() {
          pageTracingOf(client)?.addFinisher((span, since) => {
            const earliest = Math.max(since, navigationEntry()?.requestStart ?? 0);
            for (const type of ['mark', 'measure']) {
              for (const entry of performance.getEntriesByType(type) as UserEntry[]) {
                const end = entry.startTime + entry.duration;
                if (end < since || isReactTrack(entry) || matches(entry.name, ignore)) continue;
                timedChild(client, span, {
                  name: entry.name,
                  op: type,
                  start: Math.max(entry.startTime, earliest),
                  end: Math.max(end, earliest),
                  attributes: {
                    'sentry.origin': `auto.browser.user_timing.${type}`,
                    ...detailAttributes(entry.detail),
                  },
                });
              }
            }
          });
        },
      });
    },
  };
}
