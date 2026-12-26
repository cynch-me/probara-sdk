// Tests that ask for no screenshot.
import { expect, test } from '@playwright/test';
import { probaraSnap } from '@probara/playwright-reporter';

test('shows the cart', async ({ page }) => {
  await page.setContent('<h1>Cart</h1>');
});

test('opens a chat beside the cart', async ({ page, context }) => {
  await page.setContent('<body style="background: teal">Cart</body>');
  const chat = await context.newPage();
  await chat.setContent('<body style="background: gold">Chat</body>');
  await probaraSnap(page, 'opens a chat beside the cart');
});

test('pays', async ({ page }) => {
  await page.setContent('<h1>Pay</h1>');
  expect(1).toBe(2);
});
