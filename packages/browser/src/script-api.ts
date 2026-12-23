/**
 * What the script-tag builds do as they load: when the loader of the README ran before, the calls it
 * queued are made, `init` first, and the uncaught errors and unhandled rejections it held are sent as
 * unhandled. These builds cannot split their code, so the replay loads the engine's published replay
 * script, and the feedback widget its own published script.
 */
import { loadFeedbackScript } from './feedback-script.js';
import { setFeedbackLoader } from './feedback-loader.js';
import { setReplayLoader } from './replay-loader.js';
import { loadReplayScript } from './replay-script.js';
import type { captureException, init } from './sdk.js';

export interface ScriptApi {
  init: typeof init;
  captureException: typeof captureException;
}

type Queued = readonly [method: string, args: readonly unknown[]];

const QUEUEABLE = new Set([
  'init',
  'captureException',
  'captureMessage',
  'captureEvent',
  'captureFeedback',
  'addBreadcrumb',
  'addAttachment',
  'setUser',
  'setTag',
  'setTags',
  'setContext',
  'setExtra',
  'setExtras',
  'setLevel',
  'setFingerprint',
  'setAttribute',
  'setAttributes',
]);

function isQueued(value: unknown): value is Queued {
  return Array.isArray(value) && typeof value[0] === 'string' && Array.isArray(value[1]);
}

function replay(api: ScriptApi, [method, args]: Queued): void {
  if (method === 'error' || method === 'unhandledrejection') {
    const type = method === 'error' ? 'onerror' : 'onunhandledrejection';
    api.captureException(args[0], { mechanism: { type, handled: false } });
    return;
  }
  if (!QUEUEABLE.has(method)) return;
  const call = (api as unknown as Record<string, (...given: readonly unknown[]) => unknown>)[
    method
  ];
  call?.(...args);
}

/** Makes the calls the loader queued, `init` first; then `Probara` is this build. */
function takeOver(api: ScriptApi): void {
  const page = globalThis as { Probara?: unknown };
  const held = (page.Probara as { _q?: unknown } | undefined)?._q;
  page.Probara = api;
  if (!Array.isArray(held)) return;
  const queue = held.filter(isQueued);
  const init = queue.findLast(([method]) => method === 'init');
  if (init !== undefined) replay(api, init);
  for (const call of queue) {
    if (call[0] === 'init') continue;
    try {
      replay(api, call);
    } catch {
      // A queued call never stops the others.
    }
  }
}

/** Makes `api` the page's `Probara`; nothing here breaks the page that loads it. */
export function installScript(api: ScriptApi): void {
  try {
    setReplayLoader(loadReplayScript);
    setFeedbackLoader(loadFeedbackScript);
    takeOver(api);
  } catch {
    // Never break the page that loads it.
  }
}
