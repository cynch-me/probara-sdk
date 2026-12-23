import { defineConfig, type UserConfig } from 'tsdown';

// The builds:
// - `dist/index.js`, with its types: the ES module npm users import. The private error core
//   (`@probara/error-core`) is bundled in, its types too, so it is never a dependency. The capture
//   engine, `@probara/vis-capture`, stays a dependency, resolved by the user's bundler, so a page
//   that also runs Probara Vis shares one copy; its replay entry (`@probara/vis-capture/replay`)
//   is imported lazily, only when a replay records;
// - `dist/probara.browser.min.js`: one self-contained minified file for a script tag, the engine
//   and the error core bundled in, which sets the global `Probara` and makes the calls the
//   README's loader queued. The replay entry stays out of it (an IIFE cannot split code): it loads
//   the engine's published replay script instead (`replay-script.ts`), and the feedback widget
//   its own script (`feedback-script.ts`);
// - `dist/probara.browser.telemetry.min.js`: the same with tracing, logs and metrics, which the
//   first leaves out so that a page that only reports errors does not load them;
// - `dist/probara.feedback.min.js`: the feedback widget for the script-tag build, which sets the
//   global `ProbaraFeedback`; loaded only when the widget is shown;
// - `dist/replay-worker.js`: the worker that compresses replays, for `workerUrl` on pages whose
//   policy refuses workers from `blob:` URLs.

// The script-tag builds keep everything: what an app can leave out is for its own bundler to say.
const KEEP_EVERYTHING = {
  'globalThis.__PROBARA_NO_DEBUG__': 'false',
  'globalThis.__PROBARA_NO_WORKER__': 'false',
};

const script = {
  define: KEEP_EVERYTHING,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  tsconfig: 'tsconfig.build.json',
  dts: false,
  minify: true,
  sourcemap: true,
  outDir: 'dist',
  clean: false,
  outputOptions: { entryFileNames: '[name].js' },
  deps: {
    alwaysBundle: ['@probara/error-core', '@probara/vis-capture'],
    // Never bundled: the script-tag build replaces the lazy import with the published script.
    neverBundle: ['@probara/vis-capture/replay', /feedback-widget\.js$/],
  },
} satisfies UserConfig;

const scriptTag = { ...script, globalName: 'Probara' } satisfies UserConfig;

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    tsconfig: 'tsconfig.build.json',
    // The error core's sources are compiled with the package's (eagerly: they live outside `src`).
    dts: { tsc: { eager: true } },
    outDir: 'dist',
    clean: true,
    deps: {
      alwaysBundle: ['@probara/error-core'],
    },
  },
  { ...scriptTag, entry: { 'probara.browser.min': 'src/script.ts' } },
  { ...scriptTag, entry: { 'probara.browser.telemetry.min': 'src/script-telemetry.ts' } },
  {
    ...scriptTag,
    entry: { 'probara.feedback.min': 'src/feedback-widget.ts' },
    globalName: 'ProbaraFeedback',
  },
  { ...script, entry: { 'replay-worker': 'src/replay/worker.ts' } },
]);
