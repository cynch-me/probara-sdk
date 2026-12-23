/** Runs the SDK's own work where Angular does not see it. */

interface ZoneGlobal {
  Zone?: { root?: { run<T>(callback: () => T): T } };
}

/**
 * Runs `callback` outside Angular's zone, whose timers would otherwise make Angular check the app;
 * as it is in an app without zone.js. Read on each call, as zone.js may load after the SDK.
 */
export function runOutsideAngular<T>(callback: () => T): T {
  const root = (globalThis as ZoneGlobal).Zone?.root;
  return typeof root?.run === 'function' ? root.run(callback) : callback();
}
