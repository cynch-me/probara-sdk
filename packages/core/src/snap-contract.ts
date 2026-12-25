/**
 * What the Snap API takes today of what an adapter captures: the one place that knows. A capture, or a part of one, it
 * does not take yet stays out of the build, and the log says so; the day the generated API takes it, its line goes.
 */
import type { Logger } from './logger.js';
import type { SnapScreenshotInput } from './snap.js';

const KINDS = {
  repeat: ['repeated screenshot', 'repeated screenshots'],
  aria: ['ARIA snapshot', 'ARIA snapshots'],
  text: ['text snapshot', 'text snapshots'],
} as const;

/** What a user asks of a screenshot that the API does not take, by the name of its option. */
const OPTIONS = {
  baseName: 'baseName',
  description: 'description',
  diff: 'diff',
  tags: 'tag',
} as const;

function listOf(parts: readonly string[]): string {
  return parts.length < 2
    ? parts.join('')
    : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;
}

function kindOf({
  kind,
  repeat = 0,
}: SnapScreenshotInput): keyof typeof KINDS | 'image' | 'failure' {
  if (kind !== undefined && kind !== 'image') return kind;
  return repeat > 0 ? 'repeat' : 'image';
}

/** The screenshots the API takes, in order. */
export function acceptedSnaps(screenshots: readonly SnapScreenshotInput[]): SnapScreenshotInput[] {
  return screenshots.filter((screenshot) => kindOf(screenshot) === 'image');
}

/** Says what a user asked for that stays out. The failures an adapter collects by itself are only a debug line. */
export function reportLeftOutSnaps(
  screenshots: readonly SnapScreenshotInput[],
  logger: Logger,
): void {
  const left = Object.entries(KINDS).flatMap(([kind, [one, many]]) => {
    const count = screenshots.filter((screenshot) => kindOf(screenshot) === kind).length;
    return count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];
  });
  if (left.length > 0) logger.warn(`Probara Snap does not take ${listOf(left)} yet: left out`);
  const options = Object.entries(OPTIONS).flatMap(([field, option]) =>
    screenshots.some((each) => each[field as keyof typeof OPTIONS] !== undefined) ? [option] : [],
  );
  if (options.length > 0) {
    logger.warn(`Probara Snap does not take the ${listOf(options)} of a screenshot yet: left out`);
  }
  const stories = screenshots.filter(({ story }) => story !== undefined).length;
  if (stories > 0) {
    logger.debug(
      `Left the story of ${stories} ${stories === 1 ? 'screenshot' : 'screenshots'} out of Probara Snap`,
    );
  }
  const failures = screenshots.filter(({ kind }) => kind === 'failure').length;
  if (failures > 0) logger.debug(`Left ${failures} failure screenshots out of Probara Snap`);
}
