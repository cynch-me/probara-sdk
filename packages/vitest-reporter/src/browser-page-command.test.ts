import { describe, expect, it } from 'vitest';
import { snapPageCommand } from './browser-page-command.js';

describe('the version of the browser', () => {
  it('is the one Playwright says, and none for another provider or a browser it does not know', async () => {
    const page = (browser: unknown) => ({ page: { context: () => ({ browser: () => browser }) } });
    const ask = (context: object) => snapPageCommand(context, { do: 'version' });

    expect(await ask(page({ version: () => '141.0.7390.37' }))).toBe('141.0.7390.37');
    expect(await ask(page(null))).toBeNull();
    expect(await ask({ page: {} })).toBeNull();
    expect(await ask({})).toBeNull();
  });
});
