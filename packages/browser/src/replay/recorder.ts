import type { Client } from '@probara/error-core';
import {
  attachSharedCapture,
  matchesUrl,
  redactString,
  type CaptureRecord,
  type CaptureReplayEvent,
  type CaptureReplayNodes,
  type CaptureReplayWatch,
} from '@probara/vis-capture';
import type { DescribedElement } from '@probara/vis-capture/replay';
import { isRequest } from '../breadcrumbs.js';
import { COMPONENT_ATTRIBUTE, componentNameOf } from '../component-names.js';
import type { ReplayModule } from '../replay-loader.js';
import { attempt } from '../tracing/timing.js';
import { consoleBreadcrumb, keyOf } from './breadcrumbs.js';
import { canvasSamplerOf } from './canvas-sampler.js';
import { createClickTracker } from './clicks.js';
import { allowsDetail, requestSpan } from './network.js';
import type { ReplaySettings } from './options.js';
import { watchPageSpans, type PageSpans, type ReplaySpan } from './spans.js';

const INCREMENTAL = 3;
const CANVAS_MUTATION = 9;
const ACTIVITY: ReadonlySet<string> = new Set(['click', 'input', 'keypress', 'scroll']);

export interface RecorderListener {
  recorded(event: { type: number; timestamp: number }): void;
  breadcrumb(crumb: { category?: string }, at: number): void;
  span(span: ReplaySpan): void;
  active(at: number): void;
  navigated(url: string): void;
  dropped(): void;
  mutated(count: number): void;
  route(): string | undefined;
  failed(error: unknown): void;
}

export interface PageRecorder {
  record(): boolean;
  pause(): void;
  checkout(): void;
  settle(options?: { hidden: boolean }): void;
  check(now: number): void;
  stop(): void;
}

export function createPageRecorder(
  client: Client,
  settings: ReplaySettings,
  module: ReplayModule,
  listener: RecorderListener,
): PageRecorder {
  const { dsn, tunnel } = client.telemetry.options;
  const ownUrls = [client.dsn.endpoint, tunnel ?? dsn].map((url) => url.replace(/\?.*$/, ''));
  const worker = attempt(() => new URL(settings.workerUrl ?? '', location.href).href);
  const isOwn = (url: string): boolean =>
    matchesUrl(url, ownUrls) || (settings.workerUrl !== undefined && url === worker);
  let nodes: CaptureReplayNodes | undefined;
  let watch: CaptureReplayWatch | null = null;
  let spans: PageSpans | undefined;
  let stopCanvas: (() => void) | undefined;
  let previousUrl = '';

  const capture = attachSharedCapture({
    ignoreUrls: ownUrls,
    retention: 'errors',
    bodies: (url) => settings.network.bodies && allowsDetail(url, settings.network),
  });
  const idOf = (node: Node): number => nodes?.idOf(node) ?? -1;
  const privacy = module.createReplayPrivacy(
    { ...settings.privacy, alsoBlocked: () => capture.blur.selector },
    { nodeOf: (id) => nodes?.nodeOf(id) ?? null, idOf },
  );

  const describe = (element: Element): DescribedElement | null => {
    const node = privacy.describe(element);
    const name = componentNameOf(element);
    if (node !== null && name !== undefined) node.attributes[COMPONENT_ATTRIBUTE] = name;
    return node;
  };

  const clicks = createClickTracker({
    timeout: settings.slowClickTimeout,
    ignored: settings.slowClickIgnored,
    describe,
    route: () => listener.route(),
    report({ category, message, at, data }) {
      listener.breadcrumb({ type: 'default', category, message, data } as { category: string }, at);
    },
  });

  function described(element: Element | undefined): Record<string, unknown> {
    const node = element === undefined ? null : describe(element);
    return node === null ? {} : { nodeId: node.id, node };
  }

  function onRecord(record: CaptureRecord): void {
    const { ts } = record.entry;
    if (record.stream === 'events' && ACTIVITY.has(record.entry.type)) listener.active(ts);
    if (watch === null) return;
    if (isRequest(record)) {
      listener.span(requestSpan(record.entry, settings.network));
    } else if (record.stream === 'console') {
      const crumb = consoleBreadcrumb(record.entry);
      if (crumb !== null) listener.breadcrumb(crumb, ts);
    } else if (record.stream === 'events') {
      const { type, target, url, value } = record.entry;
      const { element } = record;
      const message = target?.selector ?? target?.tag ?? '';
      if (type === 'click') {
        if (element !== undefined) clicks.clicked(element, { at: ts, selector: message, url });
      } else if (type === 'input') {
        const crumb = { type: 'default', category: 'ui.input', message, data: described(element) };
        listener.breadcrumb(crumb, ts);
      } else if (type === 'keypress') {
        const data = { ...described(element), ...keyOf(value ?? '') };
        listener.breadcrumb(
          { type: 'default', category: 'ui.keyDown', message, data } as object,
          ts,
        );
      } else if (type === 'scroll') {
        clicks.scrolled(ts);
      } else if (type === 'navigation' && url !== previousUrl) {
        const data = { from: previousUrl, to: url };
        listener.breadcrumb({ type: 'default', category: 'navigation', data } as object, ts);
        const at = ts / 1000;
        listener.span({ op: 'navigation.push', description: url, start: at, end: at, data: {} });
        listener.navigated(url);
        previousUrl = url;
        clicks.reacted(ts);
      }
    }
  }

  function onEvent(event: CaptureReplayEvent, known: CaptureReplayNodes): void {
    nodes = known;
    try {
      const shown = privacy.event(event);
      if (shown !== null) listener.recorded(shown);
    } catch (error) {
      listener.failed(error);
    }
  }

  const onFocus = ({ type }: Event): void => {
    if (watch === null) return;
    const now = Date.now();
    if (type === 'blur') clicks.reacted(now);
    listener.breadcrumb({ type: 'default', category: `ui.${type}` } as object, now);
  };
  const focus = ['focus', 'blur'];
  for (const type of focus) window.addEventListener(type, onFocus);
  capture.subscribe(onRecord);

  function pause(): void {
    stopCanvas?.();
    stopCanvas = undefined;
    watch?.stop();
    watch = null;
    clicks.clear();
  }

  return {
    record() {
      pause();
      previousUrl = attempt(() => redactString(location.href)) ?? '';
      watch =
        capture.watchReplay?.(module, {
          event: onEvent,
          dropped: () => {
            listener.dropped();
          },
          mutated(count) {
            clicks.reacted(Date.now());
            listener.mutated(count);
          },
        }) ?? null;
      if (watch === null) return false;
      spans ??= watchPageSpans(client, {
        add: (span) => {
          listener.span(span);
        },
        ignores: isOwn,
        nodeId: idOf,
      });
      stopCanvas = canvasSamplerOf(client)?.({
        idOf(canvas) {
          const id = idOf(canvas);
          return id > 0 && !privacy.hides(canvas) ? id : undefined;
        },
        record(data) {
          const event = { type: INCREMENTAL, timestamp: Date.now() };
          listener.recorded({
            ...event,
            data: { source: CANVAS_MUTATION, ...data },
          } as typeof event);
        },
      });
      return true;
    },
    pause,
    checkout() {
      watch?.checkout();
    },
    settle({ hidden } = { hidden: false }) {
      spans?.take();
      if (!hidden) return;
      spans?.hidden();
      clicks.reacted(Date.now());
      clicks.check(Date.now(), true);
    },
    check: (now) => {
      clicks.check(now);
    },
    stop() {
      pause();
      spans?.stop();
      for (const type of focus) window.removeEventListener(type, onFocus);
      capture.release();
    },
  };
}
