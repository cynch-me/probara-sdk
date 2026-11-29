/**
 * How the SDK loads the feedback widget: lazily, the first time it is shown, so a page that never
 * enables it never loads its code. The npm build leaves the import for the app's bundler to split
 * into its own chunk; the script-tag build cannot split, so it loads the widget's published script
 * instead (`feedback-script.ts`).
 */
export type FeedbackWidget = typeof import('./feedback-widget.js');

let load: () => Promise<FeedbackWidget> = () => import('./feedback-widget.js');
let loading: Promise<FeedbackWidget> | undefined;

export function loadFeedbackWidget(): Promise<FeedbackWidget> {
  loading ??= load().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

/** Replaces how the widget is loaded: the script-tag build loads a script. */
export function setFeedbackLoader(loader: () => Promise<FeedbackWidget>): void {
  load = loader;
  loading = undefined;
}
