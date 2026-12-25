// Tests that ask for no screenshot.
import { expect, test } from '@playwright/test';

test('shows the cart', async ({ page }) => {
  await page.setContent('<h1>Cart</h1>');
});

test('pays', async ({ page }) => {
  await page.setContent('<h1>Pay</h1>');
  expect(1).toBe(2);
});
