// API requests of two tests, in two workers: each carries the test context of its own test.
import { expect, test } from '@probara/playwright-reporter/test-context';

test.describe('Cart PRB-7', () => {
  test('adds an item', async ({ request }) => {
    expect((await request.get('/api/add')).ok()).toBe(true);
  });

  test('removes an item', async ({ request }) => {
    expect((await request.get('/api/remove')).ok()).toBe(true);
  });
});
