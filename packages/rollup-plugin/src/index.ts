import { dirname, join } from 'node:path';
import {
  annotateComponents,
  annotationOptionsOf,
  buildFlagsOf,
  createBuildHandler,
  withSourceMap,
  type AnnotatedCode,
  type ProbaraBundlerPluginOptions,
} from '@probara/bundler-plugin-core';

export type ProbaraRollupPluginOptions = ProbaraBundlerPluginOptions;

export interface ProbaraRollupPlugin {
  name: string;
  /** Before the plugins that compile JSX; only with an option that changes the code. */
  transform?: {
    order: 'pre';
    handler(code: string, id: string): Promise<AnnotatedCode | undefined>;
  };
  writeBundle(
    outputOptions: { dir?: string | undefined; file?: string | undefined },
    bundle: Record<string, { type: string; fileName: string }>,
  ): Promise<void>;
}

/** Rollup has no `define`: `code` with each expression of `flags` replaced by its value. */
async function withFlags(
  code: string,
  id: string,
  flags: Readonly<Record<string, string>>,
): Promise<AnnotatedCode | undefined> {
  if (!Object.keys(flags).some((expression) => code.includes(expression))) return undefined;
  const { default: MagicString } = await import('magic-string');
  const result = new MagicString(code);
  for (const [expression, value] of Object.entries(flags)) result.replaceAll(expression, value);
  return withSourceMap(result, id);
}

export function probaraRollupPlugin(options: ProbaraRollupPluginOptions = {}): ProbaraRollupPlugin {
  const handle = createBuildHandler(options, { name: '@probara/rollup-plugin' });
  const annotation = annotationOptionsOf(options);
  const flags = buildFlagsOf(options);
  return {
    name: 'probara-rollup-plugin',
    ...(annotation === undefined && flags === undefined
      ? {}
      : {
          transform: {
            order: 'pre',
            // Only the SDK reads the flags, and it has no JSX.
            handler: async (code, id) =>
              (annotation && (await annotateComponents(code, id, annotation))) ??
              (flags && (await withFlags(code, id, flags))),
          },
        }),
    async writeBundle(outputOptions, bundle) {
      const dir =
        outputOptions.dir ??
        (outputOptions.file === undefined ? undefined : dirname(outputOptions.file));
      if (dir === undefined) return;
      const files = Object.values(bundle)
        .filter((output) => output.type === 'chunk')
        .map((chunk) => join(dir, chunk.fileName));
      await handle({ dir, files });
    },
  };
}
