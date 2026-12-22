/** The webpack loader of `reactComponentAnnotation`, which runs before those that compile JSX. */
import {
  annotateComponents,
  type AnnotationOptions,
} from '@probara/bundler-plugin-core/component-annotation';

interface LoaderContext {
  resourcePath: string;
  getOptions(): AnnotationOptions;
  async(): (error: Error | null, code?: string, map?: unknown) => void;
}

export default function annotationLoader(this: LoaderContext, code: string, map?: unknown): void {
  const done = this.async();
  annotateComponents(code, this.resourcePath, this.getOptions()).then(
    (annotated) => {
      done(null, annotated?.code ?? code, annotated?.map ?? map);
    },
    (error: unknown) => {
      done(error instanceof Error ? error : new Error(String(error)));
    },
  );
}
