import type { MediaRequest } from './parameters.js';

/** The browser command that sets what the media queries of the page say. */
export const MEDIA_COMMAND = 'probaraStorybookMedia';

/** Whether the browser provider could set it: Playwright alone does. */
export async function mediaCommand(context: object, media: MediaRequest): Promise<boolean> {
  const { page } = context as { page?: { emulateMedia?(media: MediaRequest): Promise<void> } };
  if (page?.emulateMedia === undefined) return false;
  await page.emulateMedia(media);
  return true;
}
