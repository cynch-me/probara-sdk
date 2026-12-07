/**
 * Artifact bundles: zips of built files and their maps with a manifest, posted to Probara for a
 * release and dist. A map needs no debug ID: Probara matches it by release, dist and URL.
 */
import { readFile } from 'node:fs/promises';
import { dirname, posix, relative, sep } from 'node:path';
import { sendWithRetries } from '../http/retry.js';
import type { BuiltFile } from './built-file.js';
import { mapDebugIdOf } from './inject.js';
import { parseMap, reasonOf, type Unreadable } from './pipeline.js';
import type { UploadTarget } from './upload.js';
import { zip, type ZipFile } from './zip.js';

/** The most files a bundle holds, its manifest included, and the most bytes, as Probara takes. */
export const MAX_BUNDLE_FILES = 1000;
export const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

export interface BundledMap {
  file: string;
  map: string;
  url: string;
  debugId: string | null;
  code: Uint8Array;
  mapBytes: Uint8Array;
  codePath: string;
  mapPath: string;
  mapReference: string;
}

const toPosix = (path: string) => path.split(sep).join('/');

/** Each built file with its map, as bundle entries; the maps that are not source maps are reported. */
export async function bundledMaps(
  files: readonly BuiltFile[],
  prefix: string,
): Promise<{ maps: BundledMap[]; unreadable: Unreadable[] }> {
  const maps: BundledMap[] = [];
  const unreadable: Unreadable[] = [];
  const base = prefix.replace(/\/+$/, '');
  for (const file of files) {
    const mapBytes = await readFile(file.mapPath);
    let debugId: unknown;
    try {
      debugId = mapDebugIdOf(parseMap(new TextDecoder().decode(mapBytes)));
    } catch (error) {
      unreadable.push({
        file: file.shown,
        map: file.mapShown,
        error: `${file.mapShown} is not a source map (${reasonOf(error)})`,
      });
      continue;
    }
    const mapReference = toPosix(relative(dirname(file.path), file.mapPath));
    const mapUrlPath = posix.normalize(posix.join(posix.dirname(file.urlPath), mapReference));
    maps.push({
      file: file.shown,
      map: file.mapShown,
      url: `${base}/${file.urlPath}`,
      debugId: typeof debugId === 'string' && debugId !== '' ? debugId : null,
      code: await readFile(file.path),
      mapBytes,
      codePath: `files/${file.urlPath}`,
      mapPath: `files/${mapUrlPath}`,
      mapReference,
    });
  }
  return { maps, unreadable };
}

/** `maps` in bundles within Probara's limits, in order. */
export function chunkBundles(maps: readonly BundledMap[]): BundledMap[][] {
  const chunks: BundledMap[][] = [];
  let current: BundledMap[] = [];
  let bytes = 0;
  for (const map of maps) {
    const size = map.code.byteLength + map.mapBytes.byteLength;
    if (
      current.length > 0 &&
      ((current.length + 1) * 2 + 1 > MAX_BUNDLE_FILES || bytes + size > MAX_BUNDLE_BYTES)
    ) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(map);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** The zip of `maps`: their files and a manifest.json naming each with its URL and type. */
export function artifactBundle(
  maps: readonly BundledMap[],
  release: string,
  dist: string | undefined,
): Buffer<ArrayBuffer> {
  const files: Record<string, unknown> = {};
  const entries: ZipFile[] = [];
  for (const map of maps) {
    const id = map.debugId === null ? {} : { 'debug-id': map.debugId };
    files[map.codePath] = {
      url: map.url,
      type: 'minified_source',
      headers: { ...id, sourcemap: map.mapReference },
    };
    files[map.mapPath] = {
      url: posix.join(posix.dirname(map.url), map.mapReference),
      type: 'source_map',
      headers: id,
    };
    entries.push({ name: map.codePath, data: map.code }, { name: map.mapPath, data: map.mapBytes });
  }
  const manifest = { release, ...(dist === undefined ? {} : { dist }), files };
  return zip([
    { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest)) },
    ...entries,
  ]);
}

/** POSTs `bundle` for `release` and `dist`; never throws. */
export async function uploadArtifactBundle(
  target: UploadTarget,
  bundle: Buffer<ArrayBuffer>,
  dist: string | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const query = new URLSearchParams({
    release: target.release,
    ...(dist === undefined ? {} : { dist }),
  });
  const endpoint = `${target.baseUrl.replace(/\/+$/, '')}/api/v1/projects/${encodeURIComponent(
    target.projectCode,
  )}/error-monitoring/artifact-bundles?${query.toString()}`;
  const sent = await sendWithRetries(
    target,
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/zip',
        Accept: 'application/json',
        'User-Agent': target.userAgent,
      },
      body: bundle,
    },
    'Upload of the artifact bundle',
  );
  if (!sent.ok) return sent;
  await sent.response.body?.cancel().catch(() => undefined);
  return { ok: true };
}
