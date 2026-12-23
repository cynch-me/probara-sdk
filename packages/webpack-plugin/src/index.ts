import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  annotationOptionsOf,
  buildFlagsOf,
  createBuildHandler,
  type ProbaraBundlerPluginOptions,
} from '@probara/bundler-plugin-core';

export type ProbaraWebpackPluginOptions = ProbaraBundlerPluginOptions;

export interface WebpackCompilationLike {
  outputOptions: { path?: string | undefined };
  getAssets(): readonly { name: string }[];
}

export interface WebpackCompilerLike {
  options?: { module: { rules: unknown[] } } | undefined;
  webpack?:
    | {
        DefinePlugin: new (definitions: Record<string, string>) => {
          apply(compiler: never): void;
        };
      }
    | undefined;
  hooks: {
    afterEmit: {
      tapPromise(name: string, hook: (compilation: WebpackCompilationLike) => Promise<void>): void;
    };
  };
}

export interface ProbaraWebpackPlugin {
  apply(compiler: WebpackCompilerLike): void;
}

/** Beside this file, in the format it was loaded in. */
const ANNOTATION_LOADER = fileURLToPath(
  new URL(`./annotation-loader${extname(fileURLToPath(import.meta.url))}`, import.meta.url),
);

export function probaraWebpackPlugin(
  options: ProbaraWebpackPluginOptions = {},
): ProbaraWebpackPlugin {
  const handle = createBuildHandler(options, { name: '@probara/webpack-plugin' });
  const annotation = annotationOptionsOf(options);
  const flags = buildFlagsOf(options);
  return {
    apply(compiler) {
      if (flags !== undefined && compiler.webpack !== undefined) {
        new compiler.webpack.DefinePlugin(flags).apply(compiler as never);
      }
      if (annotation !== undefined) {
        compiler.options?.module.rules.push({
          test: /\.[jt]sx$/,
          exclude: /[\\/]node_modules[\\/]/,
          enforce: 'pre',
          use: [{ loader: ANNOTATION_LOADER, options: annotation }],
        });
      }
      compiler.hooks.afterEmit.tapPromise('ProbaraWebpackPlugin', async (compilation) => {
        const dir = compilation.outputOptions.path;
        if (dir === undefined) return;
        const files = compilation.getAssets().map((asset) => join(dir, asset.name));
        await handle({ dir, files });
      });
    },
  };
}
