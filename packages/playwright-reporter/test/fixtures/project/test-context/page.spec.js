// A real page: the global is set before its scripts run, and its requests carry the header.
import { expect, test } from '@probara/playwright-reporter/test-context';

test('shows the page', async ({ page }) => {
  await page.goto('/page');
  const value = await page.evaluate(() => globalThis.__PROBARA_TEST_CONTEXT__);
  expect(value).toBeDefined();
  await page.evaluate(
    (context) => fetch('/global', { method: 'POST', body: JSON.stringify(context) }),
    value,
  );
});
