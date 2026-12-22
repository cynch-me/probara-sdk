/** What the clicks of the visitor start, outside a page load or navigation. */
import { getActiveSpan, type Integration } from '@probara/error-core';
import { listenToPage } from '../page-listeners.js';
import { pageTracingOf } from './browser-tracing.js';
import { attempt, observeEntries, selectorOf, timedChild } from './timing.js';

/** The shortest event the browser reports. */
const SHORTEST_EVENT_MS = 16;

/**
 * Starts a span for each click, which holds what it starts until nothing more happens or the next
 * click. Needs `browserTracingIntegration`.
 */
export function interactionsIntegration(): Integration {
  return {
    name: 'Interactions',
    setup(client) {
      let since = Infinity;
      let stop = (): void => undefined;
      const onClick = (event: Event): void => {
        since = Math.min(since, event.timeStamp);
        attempt(() =>
          pageTracingOf(client)?.startInteraction({
            name: 'Click',
            op: 'ui.action.click',
            attributes: { 'sentry.origin': 'auto.browser.interactions' },
          }),
        );
      };
      listenToPage(client, {
        start() {
          addEventListener('click', onClick, { capture: true, passive: true });
          const observer = observeEntries(
            'event',
            (entries: PerformanceEventTiming[]) => {
              for (const entry of entries) {
                const parent = getActiveSpan();
                const { name, startTime: start, duration } = entry;
                if (name !== 'click' || start < since || parent === undefined) continue;
                timedChild(client, parent, {
                  name: 'Click',
                  op: 'ui.interaction.click',
                  start,
                  end: start + duration,
                  attributes: {
                    'sentry.origin': 'auto.ui.browser.metrics',
                    'browser.web_vital.inp.target': selectorOf(entry.target),
                  },
                });
              }
            },
            { durationThreshold: SHORTEST_EVENT_MS },
          );
          stop = () => {
            observer.stop();
            removeEventListener('click', onClick, true);
          };
        },
        stop() {
          stop();
        },
      });
    },
  };
}
