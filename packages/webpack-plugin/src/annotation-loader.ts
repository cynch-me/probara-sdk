/** The webpack loader of `reactComponentAnnotation`, which runs before those that compile JSX. */
import {
  annotateComponents,
  type AnnotatedCode,
  type AnnotationOptions,
} from '@probara/bundler-plugin-core/component-annotation';

interface LoaderContext {
  resourcePath: string;
  resourceQuery?: string;
  sourceMap?: boolean;
  loaders?: readonly { path: string }[];
  _module?: { type?: string } | null;
  getOptions(): AnnotationOptions;
  async(): (error: Error | null, code?: string, map?: unknown) => void;
}

/** Whether the module is code, not the text or the URL of its file. */
const isCode = ({ _module, resourceQuery = '' }: LoaderContext): boolean =>
  _module?.type?.startsWith('asset') !== true && !/[?&](?:raw|url)\b/.test(resourceQuery);

/** external: esbuild-loader drops the map it is given, but esbuild reads one written in the code. */
const readsMapInCode = ({ sourceMap, loaders = [] }: LoaderContext): boolean =>
  sourceMap === true && loaders.some(({ path }) => /[\\/]esbuild-loader[\\/]/.test(path));

const withMapInCode = ({ code, map }: AnnotatedCode): string =>
  `${code}\n//# sourceMappingURL=${map.toUrl()}`;

export default function annotationLoader(this: LoaderContext, code: string, map?: unknown): void {
  const done = this.async();
  if (!isCode(this)) {
    done(null, code, map);
    return;
  }
  annotateComponents(code, this.resourcePath, this.getOptions()).then(
    (annotated) => {
      if (annotated === undefined) done(null, code, map);
      else
        done(null, readsMapInCode(this) ? withMapInCode(annotated) : annotated.code, annotated.map);
    },
    (error: unknown) => {
      done(error instanceof Error ? error : new Error(String(error)));
    },
  );
}
