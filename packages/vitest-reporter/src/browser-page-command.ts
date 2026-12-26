/**
 * The `probaraSnapPage` browser command: the Node side of what a capture needs of the browser provider and a page cannot
 * do for itself. It works with the Playwright provider; any other one answers `null`.
 */
import { SNAP_TARGET_ATTRIBUTE, type BrowserSnapRequest } from './browser-commands.js';

/** The part of the command context of the Playwright provider this command uses. */
export interface SnapCommandContext {
  readonly page?:
    | {
        readonly mouse?: { move(x: number, y: number): Promise<void> };
        context?(): { browser(): { version(): string } | null };
      }
    | undefined;
  /** The frame of the test, in the page of Vitest. */
  readonly iframe?: { locator(selector: string): { ariaSnapshot?(): Promise<string> } } | undefined;
}

export async function snapPageCommand(
  { page, iframe }: SnapCommandContext,
  request: BrowserSnapRequest,
): Promise<string | null> {
  if (request.do === 'unhover') {
    await page?.mouse?.move(-1, -1);
    return null;
  }
  if (request.do === 'version') return page?.context?.().browser()?.version() ?? null;
  const target = iframe?.locator(`[${SNAP_TARGET_ATTRIBUTE}="${request.target}"]`);
  return (await target?.ariaSnapshot?.()) ?? null;
}
