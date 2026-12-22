/**
 * Debug IDs of the files `probara sourcemaps inject` prepared: its snippet registers the stack of
 * an error made in each file under `globalThis._probaraDebugIds`, with the file's debug ID. The
 * innermost frame of that stack names the file as this runtime writes it, so it matches the frames
 * of the events, in browsers and in Node bundles alike.
 */
import { parseStackTrace } from './stack.js';
import type { DebugImage, ProbaraEvent } from './types.js';

type Registry = Record<string, unknown>;

interface Resolved {
  registry: Registry | undefined;
  /** Keys of `registry` read so far: a key is parsed once. */
  count: number;
  read: Set<string>;
  byFile: Map<string, string>;
}

let resolved: Resolved = { registry: undefined, count: 0, read: new Set(), byFile: new Map() };

function registryNow(): Registry | undefined {
  const value = (globalThis as { _probaraDebugIds?: unknown })._probaraDebugIds;
  return typeof value === 'object' && value !== null ? (value as Registry) : undefined;
}

/** The debug ID of each injected file loaded so far, by the file name its frames carry. */
function debugIdsByFile(): ReadonlyMap<string, string> {
  const registry = registryNow();
  if (registry !== resolved.registry) {
    resolved = { registry, count: 0, read: new Set(), byFile: new Map() };
  }
  if (registry === undefined) return resolved.byFile;
  const stacks = Object.keys(registry);
  if (stacks.length === resolved.count) return resolved.byFile;
  for (const stack of stacks) {
    if (resolved.read.has(stack)) continue;
    resolved.read.add(stack);
    const debugId = registry[stack];
    const file = parseStackTrace(stack).at(-1)?.filename;
    if (typeof debugId === 'string' && file !== undefined) resolved.byFile.set(file, debugId);
  }
  resolved.count = stacks.length;
  return resolved.byFile;
}

/** The source map image of each of `files` that has a debug ID, once per file, after `given`. */
export function debugImagesOf(
  files: Iterable<string | undefined>,
  given: readonly DebugImage[] = [],
): DebugImage[] {
  const byFile = debugIdsByFile();
  const images = [...given];
  const known = new Set<string | undefined>(images.map((image) => image.code_file));
  for (const file of files) {
    const debugId = file === undefined ? undefined : byFile.get(file);
    if (file === undefined || debugId === undefined || known.has(file)) continue;
    known.add(file);
    images.push({ type: 'sourcemap', code_file: file, debug_id: debugId });
  }
  return images;
}

/** `event` with a source map image for each frame file that has a debug ID, once per file. */
export function withDebugImages(event: ProbaraEvent): ProbaraEvent {
  const frames = event.exception?.values.flatMap((value) => value.stacktrace?.frames ?? []) ?? [];
  const images = debugImagesOf(
    frames.map(({ filename }) => filename),
    event.debug_meta?.images,
  );
  return images.length === 0 ? event : { ...event, debug_meta: { images } };
}
