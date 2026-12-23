/** When the elements the page marks with `elementtiming` were loaded and painted, as metrics. */
import { metrics, type Integration } from '@probara/error-core';
import { listenToPage } from '../page-listeners.js';
import { observeEntries, urlAttributes } from './timing.js';

interface ElementTiming extends PerformanceEntry {
  identifier: string;
  id: string;
  url: string;
  naturalWidth: number;
  naturalHeight: number;
  loadTime: number;
  renderTime: number;
  element: Element | null;
}

/** Sends `ui.element.render_time` and `ui.element.load_time` for each element with `elementtiming`. */
export function elementTimingIntegration(): Integration {
  let stop = (): void => undefined;
  return {
    name: 'ElementTiming',
    setup(client) {
      listenToPage(client, {
        start() {
          stop = observeEntries('element', (entries: ElementTiming[]) => {
            for (const entry of entries) {
              const attributes = {
                'sentry.origin': 'auto.ui.browser.element_timing',
                'ui.element.identifier': entry.identifier,
                'ui.element.paint_type': entry.name,
                'ui.element.id': entry.id === '' ? undefined : entry.id,
                'ui.element.type': entry.element?.localName,
                'ui.element.url':
                  entry.url === '' ? undefined : urlAttributes(client, entry.url)['url.full'],
                'ui.element.width': entry.naturalWidth > 0 ? entry.naturalWidth : undefined,
                'ui.element.height': entry.naturalHeight > 0 ? entry.naturalHeight : undefined,
              };
              const times = {
                'ui.element.render_time': entry.renderTime,
                'ui.element.load_time': entry.loadTime,
              };
              for (const [name, value] of Object.entries(times)) {
                if (value > 0)
                  metrics.distribution(name, value, { unit: 'millisecond', attributes });
              }
            }
          }).stop;
        },
        stop() {
          stop();
        },
      });
    },
  };
}
