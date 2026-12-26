/** How the workers of a test-runner run hand their captures to its reporter: one folder, one file per visit. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  /** The same for each visit of the story in a browser. */
  id: string;
  /** How many visits of it came before. */
  retry: number;
  /** The file of the story, relative to the project. */
  file?: string;
  titlePath: string[];
  attachments: { name: string; contentType: string; path: string }[];
}

/** Writes what one visit of a story captured, beside the visits before it. */
export function writeCaptures(
  dir: string,
  identity: readonly (string | undefined)[],
  {
    attachments,
    ...test
  }: Omit<StoryRecord, 'id' | 'retry' | 'attachments'> & { attachments: readonly CaptureFile[] },
): void {
  mkdirSync(dir, { recursive: true });
  const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32);
  let retry = 0;
  while (existsSync(join(dir, `${id}-${retry}.json`))) retry += 1;
  const record: StoryRecord = {
    ...test,
    id,
    retry,
    attachments: attachments.map(({ name, contentType, body = Buffer.alloc(0) }, index) => {
      const path = join(dir, `${id}-${retry}-${index}`);
      writeFileSync(path, body);
      return { name, contentType, path };
    }),
  };
  writeFileSync(join(dir, `${id}-${retry}.json`), JSON.stringify(record));
}

export function readCaptures(dir: string): StoryRecord[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as StoryRecord)
    .sort(
      (a, b) =>
        a.titlePath.join('\n').localeCompare(b.titlePath.join('\n')) ||
        a.id.localeCompare(b.id) ||
        a.retry - b.retry,
    );
}
