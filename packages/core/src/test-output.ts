/**
 * What a failed test printed, as its result carries it (`output`): only the end, which is where a
 * failure shows. The whole output, when an adapter keeps it, is an attachment.
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { MAX_OUTPUT_LENGTH } from './limits.js';
import { stripAnsi, tail, toMultiline } from './text.js';

/** What is read of an output before it is cleaned: colours take room that is not kept. */
const MAX_RAW_LENGTH = MAX_OUTPUT_LENGTH * 4;

/** The end of the output of a test, its streams one after the other; `undefined` when it is blank. */
export function endOfOutput(streams: readonly string[]): string | undefined {
  const text = streams
    .map((stream) => toMultiline(stripAnsi(tail(stream, MAX_RAW_LENGTH))).trimEnd())
    .filter((stream) => stream !== '')
    .join('\n');
  const end = tail(text, MAX_OUTPUT_LENGTH);
  return end.trim() === '' ? undefined : end;
}

/** The end of a file as text; empty when it cannot be read. */
function endOfFile(path: string): string {
  let file: number | undefined;
  try {
    file = openSync(path, 'r');
    const { size } = fstatSync(file);
    const bytes = Buffer.alloc(Math.min(size, MAX_RAW_LENGTH));
    const read = readSync(file, bytes, 0, bytes.length, size - bytes.length);
    // A cut inside a character leaves replacement characters at the start.
    const text = bytes.toString('utf8', 0, read);
    return size > bytes.length ? text.replace(/^\uFFFD+/, '') : text;
  } catch {
    return '';
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

/** {@link endOfOutput} of streams kept in files, one per stream. */
export function endOfOutputFiles(paths: readonly string[]): string | undefined {
  return endOfOutput(paths.map(endOfFile));
}
