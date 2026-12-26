import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fencedBlocks, packageDocs, read } from '@probara/test-support/docs/markdown';

export const PACKAGE_DIR = fileURLToPath(new URL('../../', import.meta.url));

/** Before the first release there is no changelog. */
export const PAGES = packageDocs(PACKAGE_DIR).filter((file) => existsSync(file));

export const page = (path: string) => read(join(PACKAGE_DIR, path));

export interface Example {
  path: string;
  content: string;
}

/** The files the examples of a page show: each names its path in its first line. */
export function examplesOf(path: string): Example[] {
  return fencedBlocks(page(path)).flatMap(({ lang, content }) => {
    const named = /^\/\/ (\S+\.[jt]s)\n/.exec(content)?.[1];
    return (lang === 'ts' || lang === 'js') && named !== undefined
      ? [{ path: named, content }]
      : [];
  });
}
