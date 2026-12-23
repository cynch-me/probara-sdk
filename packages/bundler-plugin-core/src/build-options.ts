import type { AnnotationOptions } from './component-annotation.js';
import type { ProbaraBundlerPluginOptions } from './plugin.js';

/** How to name the components of the app; `undefined` when they are not to be. */
export function annotationOptionsOf(
  options: ProbaraBundlerPluginOptions,
): AnnotationOptions | undefined {
  const { enabled, ignoredComponents = [] } = options.reactComponentAnnotation ?? {};
  return enabled === true && options.disable !== true ? { ignoredComponents } : undefined;
}

/** The expressions of `@probara/browser` the build replaces, as its `build-flags.ts` reads them. */
const FLAGS = {
  excludeDebugStatements: 'globalThis.__PROBARA_NO_DEBUG__',
  excludeReplayWorker: 'globalThis.__PROBARA_NO_WORKER__',
} as const;

/** What the bundler defines, by expression; `undefined` when nothing is left out. */
export function buildFlagsOf(
  options: ProbaraBundlerPluginOptions,
): Record<string, 'true'> | undefined {
  const { bundleSizeOptimizations: wanted = {}, disable } = options;
  const flags = Object.entries(FLAGS).filter(
    ([option]) => wanted[option as keyof typeof FLAGS] === true,
  );
  if (disable === true || flags.length === 0) return undefined;
  return Object.fromEntries(flags.map(([, expression]) => [expression, 'true' as const]));
}
