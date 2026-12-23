import type { DescribedElement } from '@probara/vis-capture/replay';

const SLOW_AFTER_MS = 3000;
const SCROLL_WITHIN_MS = 300;
const SAME_CLICK_MS = 1000;
const ACTS = 'a, button, input[type="submit" i], input[type="button" i]';
const ACTS_ELSEWHERE = 'a[download], a[target]:not([target=""], [target="_self" i])';

interface Click {
  element: Element;
  at: number;
  message: string;
  node: DescribedElement;
  url: string;
  route: string | undefined;
  count: number;
  reacted?: number;
}

export interface ClickReport {
  category: 'ui.click' | 'ui.slowClickDetected' | 'ui.multiClick';
  message: string;
  at: number;
  data: Record<string, unknown>;
}

export interface ClickTracker {
  clicked(element: Element, click: { at: number; selector: string; url: string }): void;
  reacted(at: number): void;
  scrolled(at: number): void;
  check(now: number, leaving?: boolean): void;
  clear(): void;
}

export function createClickTracker(options: {
  timeout: number;
  ignored: string;
  describe: (element: Element) => DescribedElement | null;
  route: () => string | undefined;
  report: (report: ClickReport) => void;
}): ClickTracker {
  const { timeout, ignored, report } = options;
  const slowAfter = Math.min(SLOW_AFTER_MS, timeout);
  let pending: Click[] = [];

  function watches(element: Element): boolean {
    if (timeout <= 0 || !element.matches(ACTS) || element.matches(ACTS_ELSEWHERE)) return false;
    return ignored === '' || element.closest(ignored) === null;
  }

  function tell(click: Click, now: number, leaving: boolean): boolean {
    const { reacted, at, message, node, url, route, count } = click;
    const about = { nodeId: node.id, node, url, ...(route === undefined ? {} : { route }) };
    const slow = (timeAfterClickMs: number, endReason: 'mutation' | 'timeout'): void => {
      report({
        category: 'ui.slowClickDetected',
        message,
        at,
        data: { ...about, timeAfterClickMs, endReason, clickCount: count },
      });
    };
    if (reacted !== undefined && reacted > slowAfter) {
      slow(reacted, 'mutation');
    } else if (reacted === undefined) {
      if (now - at < timeout) return leaving;
      slow(timeout, 'timeout');
    } else {
      if (now - at < SAME_CLICK_MS && !leaving) return false;
      if (count > 1) {
        report({ category: 'ui.multiClick', message, at, data: { ...about, clickCount: count } });
      }
    }
    return true;
  }

  const reactedWithin = (at: number, limit: number): void => {
    for (const click of pending) {
      if (at >= click.at && at - click.at <= limit) click.reacted ??= at - click.at;
    }
  };

  return {
    clicked(hit, { at, selector, url }) {
      const element = hit.closest('a, button') ?? hit;
      const same = pending.find(
        (click) => click.element === element && at - click.at < SAME_CLICK_MS,
      );
      if (same !== undefined) {
        same.count += 1;
        return;
      }
      const node = options.describe(element);
      report({
        category: 'ui.click',
        message: selector,
        at,
        data: node === null ? {} : { nodeId: node.id, node },
      });
      if (node === null || !watches(element)) return;
      pending.push({
        element,
        at,
        message: selector,
        node,
        url,
        route: options.route(),
        count: 1,
      });
    },
    reacted(at) {
      reactedWithin(at, timeout);
    },
    scrolled(at) {
      reactedWithin(at, SCROLL_WITHIN_MS);
    },
    check(now, leaving = false) {
      pending = pending.filter((click) => !tell(click, now, leaving));
    },
    clear() {
      pending = [];
    },
  };
}
