import { spanToJSON, type Attributes, type Client, type Span } from '@probara/error-core';
import {
  activationStart,
  milliseconds,
  navigationEntry,
  timedChild,
  urlAttributes,
} from './timing.js';
import type {
  InteractionVital,
  LargestPaint,
  LargestPaintVital,
  LayoutShiftVital,
  MeasuredVital,
} from './web-vitals.js';

export interface VitalView {
  span: Span;
  pageLoad: Span | undefined;
}

type Timed = Parameters<typeof timedChild>[2];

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

function largestPaint(client: Client, { value, at, entry, element }: LargestPaintVital): Timed {
  return {
    name: 'Largest contentful paint',
    op: 'ui.webvital.lcp',
    start: at - value,
    end: at,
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
  };
}

function layoutShift({ value, at, elements }: LayoutShiftVital): Timed {
  return {
    name: 'Cumulative layout shift',
    op: 'ui.webvital.cls',
    start: at,
    end: at,
    attributes: {
      'sentry.origin': 'auto.ui.browser.cls',
      'browser.web_vital.cls.value': value,
      ...Object.fromEntries(
        elements.map((source, index) => [
          `browser.web_vital.cls.source.${String(index + 1)}`,
          source,
        ]),
      ),
    },
  };
}

const INTERACTION_TYPES: readonly [type: string, events: RegExp][] = [
  ['drag', /^(?:drag|drop)/],
  ['hover', /^(?:mouse|pointer)(?:over|out|enter|leave)$/],
  ['press', /^(?:key|input|beforeinput|composition)/],
];

function interaction(vital: InteractionVital): Timed {
  const { value: duration, at, entry } = vital;
  const processingStart = Math.max(vital.processingStart, at);
  const processingEnd = Math.min(vital.processingEnd, at + duration);
  const type = INTERACTION_TYPES.find(([, events]) => events.test(entry.name))?.[0] ?? 'click';
  return {
    name: 'Interaction to next paint',
    op: `ui.interaction.${type}`,
    start: at,
    end: at + duration,
    attributes: {
      'sentry.origin': 'auto.ui.browser.inp',
      'sentry.exclusive_time': duration,
      'browser.web_vital.inp.value': milliseconds(duration),
      'browser.web_vital.inp.target': vital.element,
      'browser.web_vital.inp.interaction_type': type,
      'browser.web_vital.inp.input_delay': milliseconds(processingStart - at),
      'browser.web_vital.inp.processing_duration': milliseconds(processingEnd - processingStart),
      'browser.web_vital.inp.presentation_delay': milliseconds(
        Math.max(at + duration - processingEnd, 0),
      ),
    },
  };
}

export function sendVitalSpan(
  client: Client,
  vital: MeasuredVital,
  view: VitalView | undefined,
): void {
  const timed =
    vital.vital === 'lcp'
      ? largestPaint(client, vital)
      : vital.vital === 'cls'
        ? layoutShift(vital)
        : interaction(vital);
  timedChild(client, view?.span ?? null, {
    ...timed,
    attributes: {
      'sentry.exclusive_time': 0,
      'sentry.transaction': view === undefined ? undefined : spanToJSON(view.span).description,
      'sentry.pageload.span_id': view?.pageLoad?.spanContext().spanId,
      'user_agent.original': navigator.userAgent,
      'browser.navigation.id': (vital.entry as { navigationId?: string } | undefined)?.navigationId,
      ...timed.attributes,
    },
  });
}
