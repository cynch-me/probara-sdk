/**
 * How the SDK loads the DOM replay recorder: lazily, only once a replay records, so a page without
 * it never loads rrweb. The npm build imports the engine's `@probara/vis-capture/replay` entry,
 * which the app's bundler splits into its own chunk; the script-tag build cannot split, so it loads
 * the engine's published replay script instead (`replay-script.ts`).
 */
import type { CaptureReplayModule } from '@probara/vis-capture';
import type { createReplayPrivacy } from '@probara/vis-capture/replay';

export interface ReplayModule extends CaptureReplayModule {
  createReplayPrivacy: typeof createReplayPrivacy;
}

let load: () => Promise<ReplayModule> = () => import('@probara/vis-capture/replay');

/** Loads the replay recorder. */
export function loadReplayModule(): Promise<ReplayModule> {
  return load();
}

/** Replaces how the replay recorder is loaded: the script-tag build loads a script. */
export function setReplayLoader(loader: () => Promise<ReplayModule>): void {
  load = loader;
}
