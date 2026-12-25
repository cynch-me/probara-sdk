import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The files of a build that send a reader to a source the package does not ship: a source map without its sources
 * inside, or a `sourceMappingURL` to a map that is not there. Browsers and Vite warn about each of them.
 */
export function mapsWithoutSources(dist: string): string[] {
  const files = readdirSync(dist, { recursive: true, encoding: 'utf8' });
  const known = new Set(files);
  return files.filter((file) => {
    if (/\.d\.[cm]?ts\.map$/.test(file)) return true;
    if (/\.[cm]?js\.map$/.test(file)) {
      const { sources, sourcesContent = [] } = JSON.parse(
        readFileSync(join(dist, file), 'utf8'),
      ) as { sources: string[]; sourcesContent?: (string | null)[] };
      return sources.some((_, index) => typeof sourcesContent[index] !== 'string');
    }
    if (!/\.[cm]?[jt]s$/.test(file)) return false;
    const url = /\n\/\/# sourceMappingURL=(\S+)\s*$/.exec(
      readFileSync(join(dist, file), 'utf8'),
    )?.[1];
    return url !== undefined && !url.startsWith('data:') && !known.has(join(file, '..', url));
  });
}
