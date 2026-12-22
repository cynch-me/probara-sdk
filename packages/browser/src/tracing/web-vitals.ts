/**
 * The web vitals known only once the visitor is done with a page: the largest paint (LCP), the
 * layout shifts (CLS) and the slowest interaction (INP), as Google defines them. Each is one span,
 * a child of the page load or navigation it belongs to.
 */
import { spanToJSON, type Attributes, type Client, type Span } from '@probara/error-core';
import {
  activationStart,
  attempt,
  milliseconds,
  navigationEntry,
  observeEntries,
  selectorOf,
  timedChild,
  urlAttributes,
} from './timing.js';

export type FinalWebVital = 'cls' | 'inp' | 'lcp';

/** The page load or navigation the visitor is in. */
export interface VitalView {
  span: Span;
  pageLoad: Span | undefined;
}

export interface WebVitals {
  /** When the page was first hidden: what is painted later was not waited for. */
  hiddenAt: () => number;
  hidden(): void;
  /** Sends what is final once the visitor moves on to another page of the app. */
  left(): void;
  /** Starts over: the page came back from the back-forward cache at `at`. */
  restored(at: number): void;
  stop: () => void;
}

interface Vital {
  report(): void;
  restored(at: number): void;
  stop: () => void;
}

interface LargestPaint extends PerformanceEntry {
  element?: Element | null;
  id?: string;
  url?: string;
  size?: number;
  loadTime?: number;
  renderTime?: number;
}

interface LayoutShift extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
  sources?: readonly { node?: Node | null }[];
}

/** What each vital reads of the page it measures. */
interface Page {
  client: Client;
  view: () => VitalView | undefined;
  hiddenAt: () => number;
}

const MAX_SHIFT_GAP_MS = 1000;
const MAX_SHIFT_WINDOW_MS = 5000;
const MAX_INTERACTION_MS = 60_000;
const INTERACTION_THRESHOLD_MS = 40;
const MAX_INTERACTIONS = 10;
/** One interaction in this many may be slower than the one that counts. */
const INTERACTIONS_PER_OUTLIER = 50;
/** The browser gives the ids of the interactions of a page this far apart. */
const INTERACTION_ID_STEP = 7;
const MAX_KNOWN_TARGETS = 50;

function send(
  client: Client,
  view: VitalView | undefined,
  { entry, ...timed }: Parameters<typeof timedChild>[2] & { entry: PerformanceEntry | undefined },
): void {
  timedChild(client, view?.span ?? null, {
    ...timed,
    attributes: {
      'sentry.exclusive_time': 0,
      'sentry.transaction': view === undefined ? undefined : spanToJSON(view.span).description,
      'sentry.pageload.span_id': view?.pageLoad?.spanContext().spanId,
      'user_agent.original': navigator.userAgent,
      'browser.navigation.id': (entry as { navigationId?: string } | undefined)?.navigationId,
      ...timed.attributes,
    },
  });
}

/** How the wait for `entry` splits between the server, its resource and its rendering. */
function waitedFor(entry: LargestPaint, value: number): Attributes {
  const activated = activationStart();
  const since = (ms: number): number => Math.min(Math.max(ms - activated, 0), value);
  const firstByte = since(navigationEntry()?.responseStart ?? 0);
  const [resource] = performance.getEntriesByName(
    entry.url ?? '',
    'resource',
  ) as PerformanceResourceTiming[];
  const asked =
    resource === undefined
      ? firstByte
      : Math.max(firstByte, since(resource.requestStart || resource.startTime));
  const loaded = resource === undefined ? asked : Math.max(asked, since(resource.responseEnd));
  return {
    'browser.web_vital.lcp.resource_load_delay': milliseconds(asked - firstByte),
    'browser.web_vital.lcp.resource_load_duration': milliseconds(loaded - asked),
    'browser.web_vital.lcp.element_render_delay': milliseconds(value - loaded),
  };
}

function largestPaint({ client, view, hiddenAt }: Page): Vital {
  let found:
    { value: number; at: number; entry?: LargestPaint; element?: string | undefined } | undefined;
  let of: VitalView | undefined;
  let done = false;

  const observer = observeEntries('largest-contentful-paint', (entries: LargestPaint[]) => {
    if (done) return;
    for (const entry of entries) {
      const { startTime: at } = entry;
      if (at >= hiddenAt()) continue;
      of ??= view();
      const value = Math.max(at - activationStart(), 0);
      found = { value, at, entry, element: selectorOf(entry.element) };
    }
  });

  function report(): void {
    observer.take();
    if (done) return;
    done = true;
    if (found === undefined) return;
    const { value, at, entry, element } = found;
    send(client, of, {
      name: 'Largest contentful paint',
      op: 'ui.webvital.lcp',
      start: at - value,
      end: at,
      entry,
      attributes: {
        'sentry.origin': 'auto.ui.browser.lcp',
        'browser.web_vital.lcp.value': milliseconds(value),
        ...(entry === undefined
          ? {}
          : {
              'browser.web_vital.lcp.element': element,
              'browser.web_vital.lcp.id': entry.id === '' ? undefined : entry.id,
              'browser.web_vital.lcp.url':
                entry.url === undefined || entry.url === ''
                  ? undefined
                  : urlAttributes(client, entry.url)['url.full'],
              'browser.web_vital.lcp.size': entry.size,
              'browser.web_vital.lcp.load_time': milliseconds(entry.loadTime ?? 0),
              'browser.web_vital.lcp.render_time': milliseconds(entry.renderTime ?? 0),
              ...waitedFor(entry, value),
            }),
      },
    });
  }

  /** The browser looks for a larger paint until the visitor does something. */
  const onInput = (event: Event): void => {
    if (event.isTrusted) attempt(report);
  };
  const inputs = ['click', 'keydown'];
  for (const type of inputs) addEventListener(type, onInput, true);
  return {
    report,
    restored(at) {
      found = undefined;
      done = false;
      of = view();
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const now = performance.now();
          if (!done) found ??= { value: now - at, at: now };
        });
      });
    },
    stop() {
      observer.stop();
      for (const type of inputs) removeEventListener(type, onInput, true);
    },
  };
}

/** The worst burst of layout shifts: less than a second between two, and 5 seconds in all. */
function layoutShifts({ client, view }: Page): Vital {
  interface Burst {
    value: number;
    first: number;
    last: number;
    largest?: LayoutShift;
    sources: string[];
  }
  let burst: Burst | undefined;
  let worst: Burst | undefined;
  let of: VitalView | undefined;
  let done = false;

  const observer = observeEntries('layout-shift', (entries: LayoutShift[]) => {
    if (done) return;
    for (const entry of entries) {
      if (entry.hadRecentInput) continue;
      const { startTime: at, value } = entry;
      of ??= view();
      if (
        burst === undefined ||
        at - burst.last >= MAX_SHIFT_GAP_MS ||
        at - burst.first >= MAX_SHIFT_WINDOW_MS
      ) {
        burst = { value: 0, first: at, last: at, sources: [] };
      }
      burst.value += value;
      burst.last = at;
      if (value > (burst.largest?.value ?? 0)) {
        burst.largest = entry;
        burst.sources = (entry.sources ?? []).flatMap(({ node }) => selectorOf(node) ?? []);
      }
      if (worst === undefined || burst.value > worst.value) worst = burst;
    }
  });

  return {
    report() {
      observer.take();
      if (done) return;
      done = true;
      const painted = performance.getEntriesByName('first-contentful-paint').length > 0;
      if (!observer.active || (worst === undefined && !painted)) return;
      const at = worst?.largest?.startTime ?? 0;
      send(client, of ?? view(), {
        name: 'Cumulative layout shift',
        op: 'ui.webvital.cls',
        start: at,
        end: at,
        entry: worst?.largest,
        attributes: {
          'sentry.origin': 'auto.ui.browser.cls',
          'browser.web_vital.cls.value': worst?.value ?? 0,
          ...Object.fromEntries(
            (worst?.sources ?? []).map((source, index) => [
              `browser.web_vital.cls.source.${String(index + 1)}`,
              source,
            ]),
          ),
        },
      });
    },
    restored() {
      burst = undefined;
      worst = undefined;
      of = undefined;
      done = false;
    },
    stop() {
      observer.stop();
    },
  };
}

const INTERACTION_TYPES: readonly [type: string, events: RegExp][] = [
  ['drag', /^(?:drag|drop)/],
  ['hover', /^(?:mouse|pointer)(?:over|out|enter|leave)$/],
  ['press', /^(?:key|input|beforeinput|composition)/],
];

interface Interaction {
  id: number;
  duration: number;
  /** The longest of its events. */
  entry: PerformanceEventTiming;
  /** When the handlers of the events painted with it ran, the first and the last. */
  processingStart: number;
  processingEnd: number;
  target: string | undefined;
  view: VitalView | undefined;
}

type EventTiming = PerformanceEventTiming & { interactionId?: number };

/** The browser rounds the duration of an event to 8 ms, and so when it was painted. */
const PAINT_SLACK_MS = 8;

const paintedTogether = (a: PerformanceEntry, b: PerformanceEntry): boolean =>
  Math.abs(a.startTime + a.duration - b.startTime - b.duration) <= PAINT_SLACK_MS;

/** The slowest interaction of the page, but for one in 50. */
function slowestInteraction({ client, view }: Page): Vital {
  const targets = new Map<number, string | undefined>();
  let slowest: Interaction[] = [];
  let done = false;
  let ids = { first: Infinity, last: 0 };
  let before = 0;

  const countNow = (): number => {
    const known = (performance as { interactionCount?: number }).interactionCount;
    if (known !== undefined) return known;
    return ids.last === 0 ? 0 : (ids.last - ids.first) / INTERACTION_ID_STEP + 1;
  };

  /** Its handlers may remove the element before the browser reports the event. */
  const onInput = (event: Event): void => {
    attempt(() => {
      targets.set(event.timeStamp, selectorOf(event.composedPath()[0]));
      const [oldest] = targets.keys();
      if (targets.size > MAX_KNOWN_TARGETS && oldest !== undefined) targets.delete(oldest);
    });
  };
  const inputs = ['pointerdown', 'pointerup', 'click', 'keydown'];
  for (const type of inputs) addEventListener(type, onInput, true);

  const onEntries = (entries: EventTiming[]): void => {
    if (done) return;
    for (const entry of entries) {
      const { interactionId: id = 0, duration, startTime } = entry;
      if (id === 0 || duration > MAX_INTERACTION_MS) continue;
      ids = { first: Math.min(ids.first, id), last: Math.max(ids.last, id) };
      const known = slowest.find((interaction) => interaction.id === id);
      let { processingStart, processingEnd } = entry;
      if (known !== undefined && paintedTogether(known.entry, entry)) {
        processingStart = Math.min(known.processingStart, processingStart);
        processingEnd = Math.max(known.processingEnd, processingEnd);
        Object.assign(known, { processingStart, processingEnd });
      }
      if (known !== undefined && known.duration >= duration) continue;
      const target = targets.get(startTime) ?? selectorOf(entry.target) ?? known?.target;
      slowest = [
        ...slowest.filter((interaction) => interaction !== known),
        {
          id,
          duration,
          entry,
          processingStart,
          processingEnd,
          target,
          view: known?.view ?? view(),
        },
      ]
        .sort((a, b) => b.duration - a.duration)
        .slice(0, MAX_INTERACTIONS);
    }
  };
  const observers = [
    observeEntries('event', onEntries, {
      durationThreshold: INTERACTION_THRESHOLD_MS,
    }),
    observeEntries('first-input', onEntries),
  ];

  return {
    report() {
      for (const observer of observers) observer.take();
      if (done) return;
      const outliers = Math.floor((countNow() - before) / INTERACTIONS_PER_OUTLIER);
      const found = slowest[Math.min(slowest.length - 1, outliers)];
      if (found === undefined) return;
      done = true;
      const { entry, duration, target } = found;
      const { startTime } = entry;
      const processingStart = Math.max(found.processingStart, startTime);
      const processingEnd = Math.min(found.processingEnd, startTime + duration);
      const type = INTERACTION_TYPES.find(([, events]) => events.test(entry.name))?.[0] ?? 'click';
      send(client, found.view, {
        name: 'Interaction to next paint',
        op: `ui.interaction.${type}`,
        start: startTime,
        end: startTime + duration,
        entry,
        attributes: {
          'sentry.origin': 'auto.ui.browser.inp',
          'sentry.exclusive_time': duration,
          'browser.web_vital.inp.value': milliseconds(duration),
          'browser.web_vital.inp.target': target,
          'browser.web_vital.inp.interaction_type': type,
          'browser.web_vital.inp.input_delay': milliseconds(processingStart - startTime),
          'browser.web_vital.inp.processing_duration': milliseconds(
            processingEnd - processingStart,
          ),
          'browser.web_vital.inp.presentation_delay': milliseconds(
            Math.max(startTime + duration - processingEnd, 0),
          ),
        },
      });
    },
    restored() {
      slowest = [];
      done = false;
      before = countNow();
    },
    stop() {
      for (const observer of observers) observer.stop();
      for (const type of inputs) removeEventListener(type, onInput, true);
    },
  };
}

/** When the page was hidden for the first time, before now included. */
function firstHidden(): number {
  const shown = activationStart();
  const [hidden] =
    attempt(() =>
      performance
        .getEntriesByType('visibility-state')
        .filter(({ name, startTime }) => name === 'hidden' && startTime >= shown),
    ) ?? [];
  if (hidden !== undefined) return hidden.startTime;
  const { prerendering } = document as { prerendering?: boolean };
  return document.visibilityState === 'hidden' && prerendering !== true ? 0 : Infinity;
}

export function measureWebVitals(
  client: Client,
  view: () => VitalView | undefined,
  measures: (vital: FinalWebVital) => boolean,
): WebVitals {
  let hiddenAt = firstHidden();
  const page: Page = { client, view, hiddenAt: () => hiddenAt };
  const paint = measures('lcp') ? [largestPaint(page)] : [];
  const shifts = measures('cls') ? [layoutShifts(page)] : [];
  const interaction = measures('inp') ? [slowestInteraction(page)] : [];
  const all = [...paint, ...shifts, ...interaction];
  const each = (vitals: Vital[], call: (vital: Vital) => void): void => {
    for (const vital of vitals) {
      attempt(() => {
        call(vital);
      });
    }
  };
  return {
    hiddenAt: page.hiddenAt,
    hidden() {
      hiddenAt = Math.min(hiddenAt, performance.now());
      each(all, (vital) => {
        vital.report();
      });
    },
    left() {
      each([...paint, ...shifts], (vital) => {
        vital.report();
      });
    },
    restored(at) {
      hiddenAt = Infinity;
      each(all, (vital) => {
        vital.restored(at);
      });
    },
    stop() {
      each(all, (vital) => {
        vital.stop();
      });
    },
  };
}
