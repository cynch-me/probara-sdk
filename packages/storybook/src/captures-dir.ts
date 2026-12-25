/** How the workers of a test-runner run hand their captures to its reporter: one folder, one file per story and browser. */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Names the folder: the reporter sets it before Jest starts its workers, which inherit it. Empty, nothing is captured. */
export const CAPTURES_DIR_VARIABLE = 'PROBARA_STORYBOOK_CAPTURES';

/** A file of a capture, as a test attaches it. */
export interface CaptureFile {
  name: string;
  contentType: string;
  body?: Buffer;
}

export interface StoryRecord {
  /** The file of the story, relative to the project. */
  file?: string;
  titlePath: string[];
  attachments: { name: string; contentType: string; path: string }[];
}

/** Writes what one visit of a story captured. A visit that is retried takes the place of the one before. */
export function writeCaptures(
  dir: string,
  identity: readonly (string | undefined)[],
  {
    attachments,
    ...test
  }: Omit<StoryRecord, 'attachments'> & { attachments: readonly CaptureFile[] },
): void {
  mkdirSync(dir, { recursive: true });
  const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32);
  const record: StoryRecord = {
    ...test,
    attachments: attachments.map(({ name, contentType, body = Buffer.alloc(0) }, index) => {
      const path = join(dir, `${id}-${index}`);
      writeFileSync(path, body);
      return { name, contentType, path };
    }),
  };
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(record));
}

export function readCaptures(dir: string): StoryRecord[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as StoryRecord)
    .sort((a, b) => a.titlePath.join('\n').localeCompare(b.titlePath.join('\n')));
}
