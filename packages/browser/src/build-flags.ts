/**
 * What a build can leave out of the SDK: the bundler plugins define these properties as `true` for
 * their `bundleSizeOptimizations`, and the minifier then drops the code behind them. Each place reads
 * the property itself: esbuild drops nothing behind a constant that holds it.
 */
declare global {
  /** Leaves out what `debug` prints. */
  var __PROBARA_NO_DEBUG__: true | undefined;
  /** Leaves out the compression worker replays carry, for pages without a `workerUrl`. */
  var __PROBARA_NO_WORKER__: true | undefined;
}

export {};
