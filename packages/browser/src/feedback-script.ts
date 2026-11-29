/**
 * The script-tag build's feedback widget loader: the widget's own published script, of the very
 * version of this package, from jsDelivr, so a page that never shows the widget never downloads it.
 * A Content Security Policy must allow `https://cdn.jsdelivr.net` in `script-src` for the widget.
 */
import type { FeedbackWidget } from './feedback-loader.js';
import { VERSION } from './version.js';

/** Where the widget script of this version is published. */
export const FEEDBACK_SCRIPT_URL = `https://cdn.jsdelivr.net/npm/@probara/browser@${VERSION}/dist/probara.feedback.min.js`;

/** The global the widget script sets. */
const GLOBAL = 'ProbaraFeedback';

let loading: Promise<FeedbackWidget> | undefined;

function loaded(): FeedbackWidget | undefined {
  const module = (globalThis as Record<string, unknown>)[GLOBAL] as FeedbackWidget | undefined;
  return typeof module?.openForm === 'function' ? module : undefined;
}

/** Loads the widget script once; rejects when it cannot load or sets no widget. */
export function loadFeedbackScript(): Promise<FeedbackWidget> {
  loading ??= new Promise<FeedbackWidget>((resolve, reject) => {
    const already = loaded();
    if (already !== undefined) {
      resolve(already);
      return;
    }
    const script = document.createElement('script');
    script.src = FEEDBACK_SCRIPT_URL;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.addEventListener('load', () => {
      const module = loaded();
      if (module === undefined) reject(new Error('the feedback script set no widget'));
      else resolve(module);
    });
    script.addEventListener('error', () => {
      reject(new Error('the feedback script could not load'));
    });
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}
