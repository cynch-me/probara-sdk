/** What kept the page from answering while a span of it ran. */
import { getActiveSpan, type Attributes, type Client } from '@probara/error-core';
import { observeEntries, timedChild } from './timing.js';

interface ScriptTiming extends PerformanceEntry {
  invoker?: string;
  invokerType?: string;
  sourceURL?: string;
  sourceFunctionName?: string;
  sourceCharPosition?: number;
}

type LongFrame = PerformanceEntry & { scripts?: readonly ScriptTiming[] };

function scriptAttributes(script: ScriptTiming): Attributes {
  const { sourceCharPosition: position } = script;
  return {
    'browser.script.invoker': script.invoker,
    'browser.script.invoker_type': script.invokerType,
    'browser.script.source_char_position':
      position === undefined || position < 0 ? undefined : position,
    'code.file.path': script.sourceURL,
    'code.function.name': script.sourceFunctionName === '' ? undefined : script.sourceFunctionName,
  };
}

/** Records long animation frames where the browser knows them, long tasks elsewhere. */
export function traceLongTasks(
  client: Client,
  options: { frames: boolean; tasks: boolean; since: () => number },
): () => void {
  const record = (name: string, op: string, entry: PerformanceEntry, more: Attributes): void => {
    const parent = getActiveSpan();
    const { startTime: start, duration } = entry;
    if (parent === undefined || start < options.since()) return;
    const attributes = { 'sentry.origin': 'auto.ui.browser.metrics', ...more };
    timedChild(client, parent, { name, op, start, end: start + duration, attributes });
  };
  const known = (globalThis as { PerformanceObserver?: { supportedEntryTypes: readonly string[] } })
    .PerformanceObserver?.supportedEntryTypes;
  if (options.frames && known?.includes('long-animation-frame') === true) {
    return observeEntries('long-animation-frame', (entries: LongFrame[]) => {
      for (const entry of entries) {
        const [first, ...others] = entry.scripts ?? [];
        if (first === undefined) continue;
        const longest = others.reduce((a, b) => (b.duration > a.duration ? b : a), first);
        record('Long animation frame', 'ui.long_animation_frame', entry, scriptAttributes(longest));
      }
    }).stop;
  }
  if (!options.tasks) return () => undefined;
  return observeEntries('longtask', (entries: PerformanceEntry[]) => {
    for (const entry of entries) record('Long task', 'ui.long_task', entry, {});
  }).stop;
}
