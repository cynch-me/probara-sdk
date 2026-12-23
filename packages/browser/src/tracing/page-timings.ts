/** What the browser measured of a page load by itself: its phases, resources, paints and device. */
import type { Attributes, Client, Span } from '@probara/error-core';
import {
  activationStart,
  epochSeconds,
  hostOf,
  milliseconds,
  navigationEntry,
  timedChild,
  urlAttributes,
} from './timing.js';

/** Sizes the browser cannot tell are this or more. */
const UNKNOWN_SIZE = 2_147_483_647;

type TimingField = Exclude<keyof PerformanceNavigationTiming, 'toJSON'>;

const PHASES: readonly [op: string, name: string, start: TimingField, end: TimingField][] = [
  ['browser.redirect', 'Redirect', 'redirectStart', 'redirectEnd'],
  ['browser.unload_event', 'Unload event', 'unloadEventStart', 'unloadEventEnd'],
  ['browser.cache', 'Cache lookup', 'fetchStart', 'domainLookupStart'],
  ['browser.dns', 'DNS lookup', 'domainLookupStart', 'domainLookupEnd'],
  ['browser.connect', 'Connect', 'connectStart', 'connectEnd'],
  ['browser.tls_ssl', 'TLS handshake', 'secureConnectionStart', 'connectEnd'],
  ['browser.request', 'Request', 'requestStart', 'responseEnd'],
  ['browser.response', 'Response', 'responseStart', 'responseEnd'],
  [
    'browser.dom_content_loaded_event',
    'DOMContentLoaded event',
    'domContentLoadedEventStart',
    'domContentLoadedEventEnd',
  ],
  ['browser.load_event', 'Load event', 'loadEventStart', 'loadEventEnd'],
];

/** Adds the phases of the document's own load to `span`, and when its first byte arrived. */
export function addNavigationTimings(client: Client, span: Span): void {
  const entry = navigationEntry();
  if (entry === undefined) return;
  for (const [op, name, from, to] of PHASES) {
    const start = entry[from] as number;
    const end = entry[to] as number;
    if (start <= 0 || end <= start) continue;
    const redirects =
      op === 'browser.redirect' ? { 'http.redirect_count': entry.redirectCount } : {};
    timedChild(client, span, {
      name,
      op,
      start,
      end,
      attributes: { 'sentry.origin': 'auto.ui.browser.metrics', ...redirects },
    });
  }
  const { requestStart, responseStart } = entry;
  const activated = activationStart();
  span.setAttributes({
    'browser.performance.time_origin': epochSeconds(client, 0),
    'browser.performance.navigation.activation_start': milliseconds(activated),
  });
  if (responseStart <= 0 || responseStart > performance.now()) return;
  span.setAttributes({
    'browser.web_vital.ttfb.value': milliseconds(Math.max(responseStart - activated, 0)),
    'browser.web_vital.ttfb.request_time': milliseconds(responseStart - requestStart),
  });
}

const PAINTS: Readonly<Partial<Record<string, string>>> = {
  'first-paint': 'fp',
  'first-contentful-paint': 'fcp',
};

/** Adds the first paints before `hiddenAt` to `span`: a hidden page paints when it is shown. */
export function addPaints(client: Client, span: Span, hiddenAt: number): void {
  const activated = activationStart();
  for (const { name, startTime, duration } of performance.getEntriesByType('paint')) {
    timedChild(client, span, {
      name,
      op: 'browser.paint',
      start: startTime,
      end: startTime + duration,
      attributes: {
        'sentry.origin': 'auto.resource.browser.metrics',
        'browser.paint.type': name,
      },
    });
    const vital = PAINTS[name];
    if (vital === undefined || startTime >= hiddenAt) continue;
    span.setAttribute(
      `browser.web_vital.${vital}.value`,
      milliseconds(Math.max(startTime - activated, 0)),
    );
  }
}

const size = (bytes: number): number | undefined => (bytes < UNKNOWN_SIZE ? bytes : undefined);

/** Adds the resources loaded since `since` to `span`, but requests and those of `isLeftOut`. */
export function addResources(
  client: Client,
  span: Span,
  since: number,
  isLeftOut: (op: string, url: string) => boolean,
): void {
  for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
    const { initiatorType, name: url, startTime } = entry;
    if (startTime < since || initiatorType === 'fetch' || initiatorType === 'xmlhttprequest') {
      continue;
    }
    const op = `resource.${initiatorType === '' ? 'other' : initiatorType}`;
    if (isLeftOut(op, url)) continue;
    const more = entry as { renderBlockingStatus?: string; deliveryType?: string };
    const status = entry.responseStatus;
    const host = hostOf(url);
    timedChild(client, span, {
      name: host ?? op,
      op,
      start: startTime,
      end: startTime + entry.duration,
      attributes: {
        'sentry.origin': 'auto.resource.browser.metrics',
        ...urlAttributes(client, url),
        'server.address': host,
        'http.request.same_origin': url.startsWith(`${location.origin}/`),
        'http.response.status_code': status > 0 ? status : undefined,
        'http.response.size': size(entry.transferSize),
        'http.response.body.size': size(entry.encodedBodySize),
        'http.response.body.decoded_size': size(entry.decodedBodySize),
        'http.response.delivery_type': more.deliveryType,
        'resource.render_blocking_status': more.renderBlockingStatus,
      },
    });
  }
}

/** What the browser tells of the connection and the device. */
export function deviceAttributes(): Attributes {
  const { connection, deviceMemory, hardwareConcurrency } = navigator as Navigator & {
    connection?: { effectiveType?: string; type?: string; rtt?: number };
    deviceMemory?: number;
  };
  return {
    'network.connection.effective_type': connection?.effectiveType,
    'network.connection.type': connection?.type,
    'network.connection.rtt':
      connection?.rtt === undefined ? undefined : milliseconds(connection.rtt),
    'device.memory.estimated_capacity': deviceMemory,
    'device.processor_count': hardwareConcurrency,
  };
}
