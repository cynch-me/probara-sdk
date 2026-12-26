import type { FakeProbara } from '@probara/test-support/fake-probara';

export interface Screenshot {
  name: string;
  sha256: string;
  viewport?: { width: number; height: number };
  browserVersion?: string;
  colorMode?: string;
  diff?: unknown;
  kind?: string;
  parentName?: string;
  story?: {
    id: string;
    title?: string;
    name?: string;
    tags?: string[];
    play?: boolean;
    mode?: string;
  };
  sdk?: { name: string; version: string };
  test: { automationKey: string; file?: string; retry?: number };
}

/** The ARIA snapshots of the fixture, each with the screenshot it was taken with. */
export function ariaOf(fake: FakeProbara): Screenshot[] {
  return allOf(fake).filter(({ kind }) => kind === 'aria');
}

function allOf(fake: FakeProbara): Screenshot[] {
  return (fake.snapBuilds()[0]?.screenshots ?? []) as unknown as Screenshot[];
}

/** The screenshots of the stories that failed. */
export function failuresOf(fake: FakeProbara): Screenshot[] {
  return allOf(fake).filter(({ kind }) => kind === 'failure');
}

/** The screenshots of the `stories` fixture, whatever ran it: every story but the disabled, the excluded and the broken one. */
export const EXPECTED = [
  'button--captured',
  'button--clicked',
  'button--clicked-in-modes [dark]',
  'button--clicked-in-modes/open [dark]',
  'button--clicked/open',
  'button--default-viewport',
  'button--element',
  'button--element/button',
  'button--element/portal',
  'button--hooks',
  'button--media [day]',
  'button--media [night]',
  'button--moved [night]',
  'button--phone [phone]',
  'button--phone [turned]',
  'button--portal',
  'button--primary',
  'button--themes [dark]',
  'button--themes [light]',
  'button--whole',
  'button--wide',
];

export function screenshotsOf(fake: FakeProbara): Screenshot[] {
  return allOf(fake).filter(({ kind }) => kind !== 'aria' && kind !== 'failure');
}

/** One screenshot of the button stories, by what follows `button--` in its name. */
export function screenshotOf(fake: FakeProbara, name: string): Screenshot | undefined {
  return screenshotsOf(fake).find((screenshot) => screenshot.name === `button--${name}`);
}

/** The width and the height of its PNG. */
export function sizeOf(fake: FakeProbara, name: string): (number | undefined)[] {
  return imageSizeOf(fake, screenshotOf(fake, name));
}

export function imageSizeOf(
  fake: FakeProbara,
  taken: Screenshot | undefined,
): (number | undefined)[] {
  const { width, height } =
    fake
      .requestsTo('snapUploadFile')
      .map(({ body }) => body as { sha256: string; width: number; height: number })
      .find(({ sha256 }) => sha256 === taken?.sha256) ?? {};
  return [width, height];
}
