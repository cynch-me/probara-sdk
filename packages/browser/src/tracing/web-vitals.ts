/**
 * The web vitals known only once the visitor is done with a page: the largest paint (LCP), the
 * layout shifts (CLS) and the slowest interaction (INP), as Google defines them.
 */
import {
  activationStart,
  attempt,
  observeEntries,
  selectorOf,
  targetAttributes,
} from './timing.js';

export type FinalWebVital = 'cls' | 'inp' | 'lcp';

interface Measured {
  value: number;
  at: number;
  nodeIds: number[];
}

export interface LargestPaintVital extends Measured {
  vital: 'lcp';
  entry?: LargestPaint;
  element?: string | undefined;
}

export interface LayoutShiftVital extends Measured {
  vital: 'cls';
  entry?: LayoutShift;
  elements: string[];
}

export interface InteractionVital extends Measured {
  vital: 'inp';
  entry: PerformanceEventTiming;
  /** When the handlers of the events painted with it ran, the first and the last. */
  processingStart: number;
  processingEnd: number;
  target: ReturnType<typeof targetAttributes>;
}

export type MeasuredVital = LargestPaintVital | LayoutShiftVital | InteractionVital;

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

export interface LargestPaint extends PerformanceEntry {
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

export interface MeasureOptions<View> {
  /** The page load or navigation the visitor is in. */
  view: () => View | undefined;
  report: (vital: MeasuredVital, view: View | undefined) => void;
  measures?: (vital: FinalWebVital) => boolean;
  nodeId?: (node: Node) => number;
}

/** What each vital reads of the page it measures. */
interface Page<View> {
  view: () => View | undefined;
  report: (vital: MeasuredVital, view: View | undefined) => void;
  hiddenAt: () => number;
  idsOf: (nodes: readonly unknown[]) => number[];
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

function largestPaint<View>({ view, report: tell, hiddenAt, idsOf }: Page<View>): Vital {
  let found: LargestPaintVital | undefined;
  let of: View | undefined;
  let done = false;

  const observer = observeEntries('largest-contentful-paint', (entries: LargestPaint[]) => {
    if (done) return;
    for (const entry of entries) {
      const { startTime: at } = entry;
      if (at >= hiddenAt()) continue;
      of ??= view();
      const value = Math.max(at - activationStart(), 0);
      const { element } = entry;
      found = {
        vital: 'lcp',
        value,
        at,
        entry,
        element: selectorOf(element),
        nodeIds: idsOf([element]),
      };
    }
  });

  function report(): void {
    observer.take();
    if (done) return;
    done = true;
    if (found !== undefined) tell(found, of);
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
          if (!done) found ??= { vital: 'lcp', value: now - at, at: now, nodeIds: [] };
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
function layoutShifts<View>({ view, report: tell, idsOf }: Page<View>): Vital {
  interface Burst {
    value: number;
    first: number;
    last: number;
    largest?: LayoutShift;
    elements: string[];
    nodeIds: number[];
  }
  let burst: Burst | undefined;
  let worst: Burst | undefined;
  let of: View | undefined;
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
        burst = { value: 0, first: at, last: at, elements: [], nodeIds: [] };
      }
      burst.value += value;
      burst.last = at;
      if (value > (burst.largest?.value ?? 0)) {
        burst.largest = entry;
        const nodes = (entry.sources ?? []).map(({ node }) => node);
        burst.elements = nodes.flatMap((node) => selectorOf(node) ?? []);
        burst.nodeIds = idsOf(nodes);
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
      const { largest: entry, value = 0, elements = [], nodeIds = [] } = worst ?? {};
      tell(
        {
          vital: 'cls',
          value,
          at: entry?.startTime ?? 0,
          elements,
          nodeIds,
          ...(entry === undefined ? {} : { entry }),
        },
        of ?? view(),
      );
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

interface Interaction<View> extends InteractionVital {
  id: number;
  view: View | undefined;
}

type EventTiming = PerformanceEventTiming & { interactionId?: number };

/** The browser rounds the duration of an event to 8 ms, and so when it was painted. */
const PAINT_SLACK_MS = 8;

const paintedTogether = (a: PerformanceEntry, b: PerformanceEntry): boolean =>
  Math.abs(a.startTime + a.duration - b.startTime - b.duration) <= PAINT_SLACK_MS;

/** The slowest interaction of the page, but for one in 50. */
function slowestInteraction<View>({ view, report: tell, idsOf }: Page<View>): Vital {
  const aimedAt = (node: Node | null) => ({
    target: targetAttributes(node),
    nodeIds: idsOf([node]),
  });
  const targets = new Map<number, ReturnType<typeof aimedAt>>();
  let slowest: Interaction<View>[] = [];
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
      targets.set(event.timeStamp, aimedAt(event.composedPath()[0] as Node));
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
      if (known !== undefined && known.value >= duration) continue;
      const target =
        targets.get(startTime) ?? (entry.target ? aimedAt(entry.target) : (known ?? aimedAt(null)));
      slowest = [
        ...slowest.filter((interaction) => interaction !== known),
        {
          ...target,
          vital: 'inp' as const,
          id,
          value: duration,
          at: startTime,
          entry,
          processingStart,
          processingEnd,
          view: known?.view ?? view(),
        },
      ]
        .sort((a, b) => b.value - a.value)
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
      tell(found, found.view);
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

export function measureWebVitals<View>({
  view,
  report,
  measures = () => true,
  nodeId,
}: MeasureOptions<View>): WebVitals {
  let hiddenAt = firstHidden();
  const page: Page<View> = {
    view,
    report,
    hiddenAt: () => hiddenAt,
    idsOf: (nodes) =>
      nodeId === undefined
        ? []
        : nodes.map((node) => (node instanceof Node ? nodeId(node) : -1)).filter((id) => id > 0),
  };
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
