/** What the parts of the page tracing share: times, URLs, observers, and that their failures stay in the SDK. */
import {
  RecordingSpan,
  collects,
  startInactiveSpan,
  type Attributes,
  type AttributeWithUnit,
  type Client,
  type Span,
} from '@probara/error-core';
import { REDACTED, cssSelector, redactString } from '@probara/vis-capture';
import { componentNameOf } from '../component-names.js';

/** What `read` returns, or nothing when it throws: tracing never breaks the page. */
export function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

const SLEPT_SECONDS = 1;

/**
 * The seconds since the epoch of `ms`, a time of the page's performance entries, on the clock of
 * the other spans, which leaves the precise one once the machine slept.
 */
export function epochSeconds(client: Client, ms: number): number {
  const { timeOrigin } = performance;
  const slept = client.telemetry.timestamp() - (timeOrigin + performance.now()) / 1000;
  const seconds = (timeOrigin + ms) / 1000 + (Math.abs(slept) > SLEPT_SECONDS ? slept : 0);
  return Math.round(seconds * 1e6) / 1e6;
}

export function milliseconds(value: number): AttributeWithUnit {
  return { value, unit: 'millisecond' };
}

/** Records a finished child of `parent` from the performance times it started and ended at. */
export function timedChild(
  client: Client,
  parent: Span | null,
  timed: { name: string; op: string; start: number; end: number; attributes: Attributes },
): void {
  startInactiveSpan({
    name: timed.name,
    op: timed.op,
    parentSpan: parent,
    startTime: epochSeconds(client, timed.start),
    attributes: timed.attributes,
  }).end(epochSeconds(client, timed.end));
}

export interface EntryObserver {
  /** Whether the browser reports these entries. */
  readonly active: boolean;
  /** Hands over the entries still waiting. */
  take: () => void;
  stop: () => void;
}

/** Calls `onEntries` with the entries of `type`, those before now included; nothing without support. */
export function observeEntries(
  type: string,
  onEntries: (entries: never[]) => void,
  options: { durationThreshold?: number } = {},
): EntryObserver {
  let active = false;
  let stop = (): void => undefined;
  let take = (): void => undefined;
  attempt(() => {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) return;
    const receive = (entries: PerformanceEntryList): void => {
      attempt(() => {
        onEntries(entries as never[]);
      });
    };
    const observer = new PerformanceObserver((list) => {
      receive(list.getEntries());
    });
    observer.observe({ type, buffered: true, ...options });
    active = true;
    take = () => {
      receive(observer.takeRecords());
    };
    stop = () => {
      observer.disconnect();
    };
  });
  return {
    active,
    take: () => {
      take();
    },
    stop: () => {
      stop();
    },
  };
}

export function navigationEntry(): PerformanceNavigationTiming | undefined {
  return attempt(
    () => performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined,
  );
}

/** When a prerendered page was shown; 0 for the others. */
export function activationStart(): number {
  return (navigationEntry() as { activationStart?: number } | undefined)?.activationStart ?? 0;
}

const elementOf = (node: unknown): Element | null | undefined =>
  node instanceof Element ? node : (node as Node | null | undefined)?.parentElement;

export function selectorOf(node: unknown): string | undefined {
  const element = elementOf(node);
  return element === null || element === undefined ? undefined : cssSelector(element);
}

/** What a span of an interaction says of `node`, its target. */
export const targetAttributes = (node: unknown) => ({
  'browser.web_vital.inp.target': selectorOf(node),
  'ui.component_name': componentNameOf(elementOf(node)),
});

/** Query parameters that are secrets as a whole, beside those `redactString` knows. */
const SECRET_PARAMETER = /^(?:code|key|jwt|pwd|sid|otp|state|ticket)$/i;

/** `url` as `url.*` attributes, without credentials, secrets nor what `dataCollection` leaves out. */
export function urlAttributes(client: Client, url: string): Attributes {
  if (url.startsWith('data:')) return { 'url.full': url.split(',')[0], 'url.scheme': 'data' };
  const parsed = attempt(() => new URL(url, location.href));
  if (parsed === undefined) return {};
  parsed.username = '';
  parsed.password = '';
  const { urlQueryParams } = client.telemetry.dataCollection;
  if (urlQueryParams === false) parsed.search = '';
  for (const key of new Set(parsed.searchParams.keys())) {
    if (SECRET_PARAMETER.test(key) || !collects(urlQueryParams, key)) {
      parsed.searchParams.set(key, REDACTED);
    }
  }
  const full = redactString(parsed.href);
  const [, query, fragment] = /^[^?#]*(?:\?([^#]*))?(?:#(.*))?$/.exec(full) ?? [];
  return {
    'url.full': full,
    'url.scheme': parsed.protocol.slice(0, -1),
    'url.domain': parsed.hostname === '' ? undefined : parsed.hostname,
    'url.path': redactString(parsed.pathname),
    'url.query': query === '' ? undefined : query,
    'url.fragment': fragment === '' ? undefined : fragment,
  };
}

export function hostOf(url: string): string | undefined {
  const host = attempt(() => new URL(url, location.href).hostname);
  return host === '' ? undefined : host;
}

export function isRecorded(span: Span | undefined): span is RecordingSpan {
  return span instanceof RecordingSpan;
}
