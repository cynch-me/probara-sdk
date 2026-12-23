import type { Client } from '@probara/error-core';
import { redactString } from '@probara/vis-capture';
import { epochSeconds, observeEntries } from '../tracing/timing.js';
import { measureWebVitals, type MeasuredVital } from '../tracing/web-vitals.js';

export interface ReplaySpan {
  op: string;
  description: string;
  start: number;
  end: number;
  data?: Record<string, unknown>;
}

const VITALS = {
  lcp: { name: 'largest-contentful-paint', good: 2500, poor: 4000 },
  cls: { name: 'cumulative-layout-shift', good: 0.1, poor: 0.25 },
  inp: { name: 'interaction-to-next-paint', good: 200, poor: 500 },
};
const RECORDED_REQUESTS = new Set(['fetch', 'xmlhttprequest', 'beacon']);

export function memorySpan(now: number): ReplaySpan | undefined {
  const { memory } = performance as { memory?: Record<string, number> };
  if (memory === undefined) return undefined;
  const { jsHeapSizeLimit, totalJSHeapSize, usedJSHeapSize } = memory;
  const at = now / 1000;
  return {
    op: 'memory',
    description: 'memory',
    start: at,
    end: at,
    data: { memory: { jsHeapSizeLimit, totalJSHeapSize, usedJSHeapSize } },
  };
}

export interface PageSpans {
  take(): void;
  hidden(): void;
  stop(): void;
}

export function watchPageSpans(
  client: Client,
  options: {
    add: (span: ReplaySpan) => void;
    ignores: (url: string) => boolean;
    nodeId: (node: Node) => number;
  },
): PageSpans {
  const { add } = options;
  const at = (ms: number): number => epochSeconds(client, ms);

  const observers = [
    observeEntries('navigation', (entries: PerformanceNavigationTiming[]) => {
      for (const entry of entries) {
        if (entry.loadEventEnd === 0) continue;
        add({
          op: `navigation.${entry.type}`,
          description: redactString(entry.name),
          start: at(entry.startTime),
          end: at(entry.startTime + entry.duration),
          data: {
            size: entry.transferSize,
            decodedBodySize: entry.decodedBodySize,
            encodedBodySize: entry.encodedBodySize,
            duration: entry.duration,
            domInteractive: entry.domInteractive,
            domContentLoadedEventStart: entry.domContentLoadedEventStart,
            domContentLoadedEventEnd: entry.domContentLoadedEventEnd,
            loadEventStart: entry.loadEventStart,
            loadEventEnd: entry.loadEventEnd,
            domComplete: entry.domComplete,
            redirectCount: entry.redirectCount,
          },
        });
      }
    }),
    observeEntries('paint', (entries: PerformanceEntry[]) => {
      for (const { name, startTime } of entries) {
        add({ op: 'paint', description: name, start: at(startTime), end: at(startTime) });
      }
    }),
    observeEntries('resource', (entries: PerformanceResourceTiming[]) => {
      for (const entry of entries) {
        const { initiatorType, name, startTime, duration } = entry;
        if (RECORDED_REQUESTS.has(initiatorType) || options.ignores(name)) continue;
        add({
          op: `resource.${initiatorType}`,
          description: redactString(name),
          start: at(startTime),
          end: at(startTime + duration),
          data: {
            size: entry.transferSize,
            statusCode: (entry as { responseStatus?: number }).responseStatus,
            decodedBodySize: entry.decodedBodySize,
            encodedBodySize: entry.encodedBodySize,
          },
        });
      }
    }),
  ];

  const vitals = measureWebVitals({
    view: () => undefined,
    nodeId: options.nodeId,
    report(vital: MeasuredVital) {
      const { name, good, poor } = VITALS[vital.vital];
      const { value, nodeIds } = vital;
      const start = at(vital.at);
      add({
        op: 'web-vital',
        description: name,
        start,
        end: start,
        data: {
          value,
          size: value,
          rating: value <= good ? 'good' : value <= poor ? 'needs-improvement' : 'poor',
          nodeIds,
          ...(vital.vital === 'cls'
            ? {
                attributions:
                  vital.entry === undefined ? [] : [{ value: vital.entry.value, nodeIds }],
              }
            : {}),
        },
      });
    },
  });

  return {
    take() {
      for (const observer of observers) observer.take();
    },
    hidden() {
      vitals.hidden();
    },
    stop() {
      for (const observer of observers) observer.stop();
      vitals.stop();
    },
  };
}
