// A real page: the global is set before its scripts run, its own-origin requests carry the
// header, and a request to another origin goes out as the page sent it, with no preflight.
import { expect, test } from '@probara/playwright-reporter/test-context';

test('shows the page', async ({ page }) => {
  await page.goto('/page');
  const value = await page.evaluate(() => globalThis.__PROBARA_TEST_CONTEXT__);
  expect(value).toBeDefined();
  await page.evaluate(
    (context) => fetch('/global', { method: 'POST', body: JSON.stringify(context) }),
    value,
  );
  const elsewhere = process.env.ECHO_URL.replace('127.0.0.1', 'localhost');
  await page.evaluate(
    (url) => fetch(url, { method: 'POST', body: 'cross' }).catch(() => undefined),
    `${elsewhere}/cross`,
  );
});
