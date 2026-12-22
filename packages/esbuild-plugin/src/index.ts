import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import {
  annotateComponents,
  annotationOptionsOf,
  buildFlagsOf,
  createBuildHandler,
  type ProbaraBundlerPluginOptions,
} from '@probara/bundler-plugin-core';

export type ProbaraEsbuildPluginOptions = ProbaraBundlerPluginOptions;

export interface EsbuildBuildLike {
  initialOptions: {
    metafile?: boolean | undefined;
    write?: boolean | undefined;
    outdir?: string | undefined;
    outfile?: string | undefined;
    absWorkingDir?: string | undefined;
    define?: Record<string, string> | undefined;
    loader?: Record<string, string> | undefined;
  };
  onLoad(
    options: { filter: RegExp; namespace: 'file' },
    callback: (file: {
      path: string;
      with?: Record<string, string> | undefined;
    }) => Promise<{ contents: string; loader: 'jsx' | 'tsx'; resolveDir: string } | undefined>,
  ): void;
  onEnd(
    callback: (result: {
      errors: readonly unknown[];
      metafile?: { outputs: Record<string, unknown> } | undefined;
    }) => Promise<void>,
  ): void;
}

export interface ProbaraEsbuildPlugin {
  name: string;
  setup(build: EsbuildBuildLike): void;
}

export function probaraEsbuildPlugin(
  options: ProbaraEsbuildPluginOptions = {},
): ProbaraEsbuildPlugin {
  const name = '@probara/esbuild-plugin';
  const handle = createBuildHandler(options, { name });
  const annotation = annotationOptionsOf(options);
  const flags = buildFlagsOf(options);
  return {
    name: 'probara-esbuild-plugin',
    setup(build) {
      const initial = build.initialOptions;
      initial.metafile = true;
      if (flags !== undefined) initial.define = { ...flags, ...initial.define };
      if (annotation !== undefined) {
        build.onLoad({ filter: /\.[jt]sx$/, namespace: 'file' }, async (file) => {
          const { path } = file;
          // Imported as text or the like, with `type`.
          if (file.with?.['type'] !== undefined) return undefined;
          const extension = extname(path);
          const loader = initial.loader?.[extension] ?? extension.slice(1);
          if (loader !== 'jsx' && loader !== 'tsx') return undefined;
          const annotated = await annotateComponents(
            await readFile(path, 'utf8'),
            path,
            annotation,
          );
          if (annotated === undefined) return undefined;
          // esbuild reads the path of a source from the directory of the file.
          annotated.map.sources = [basename(path)];
          return {
            contents: `${annotated.code}\n//# sourceMappingURL=${annotated.map.toUrl()}`,
            loader,
            resolveDir: dirname(path),
          };
        });
      }
      build.onEnd(async (result) => {
        if (options.disable === true || result.errors.length > 0) return;
        if (initial.write === false) {
          if (options.silent !== true) {
            console.warn(
              `[${name}] esbuild was run with write: false, so there is no file to inject or upload`,
            );
          }
          return;
        }
        const cwd = initial.absWorkingDir ?? process.cwd();
        const out =
          initial.outdir ?? (initial.outfile === undefined ? undefined : dirname(initial.outfile));
        if (out === undefined || result.metafile === undefined) return;
        const files = Object.keys(result.metafile.outputs).map((path) => resolve(cwd, path));
        await handle({ dir: resolve(cwd, out), files });
      });
    },
  };
}
