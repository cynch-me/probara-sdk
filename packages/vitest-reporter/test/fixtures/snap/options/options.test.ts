import { probaraAriaSnapshot, probaraSnap, probaraTextSnapshot } from '@probara/vitest-reporter';
import { expect, it } from 'vitest';

it('captures what its options say', async () => {
  document.body.innerHTML =
    '<main style="height: 700px; margin: 20px"><button style="width: 100px; height: 40px">Pay</button><p>Cart</p></main>';
  const before = document.documentElement.outerHTML;
  const size = [innerWidth, innerHeight];

  await probaraSnap();
  await probaraSnap('button', {
    element: { element: () => document.querySelector('button') },
  });
  await probaraSnap('padded', { element: 'button', padding: 5 });
  await probaraSnap('clip', { clip: { x: 0, y: 0, width: 50, height: 30 } });
  await probaraSnap('sizes', { viewports: [{ width: 300, height: 400 }, 'iphone-14'] });
  await probaraSnap('large', { viewports: [{ width: 1600, height: 1000 }] });
  await probaraSnap('aria', { ariaSnapshot: true });
  await probaraAriaSnapshot('tree', { element: 'button' });
  await probaraTextSnapshot(document.querySelector('button'), { name: 'markup' });

  expect(document.documentElement.outerHTML).toBe(before);
  expect([innerWidth, innerHeight]).toEqual(size);
});

it('takes its screenshots again when it is repeated', { repeats: 1 }, async () => {
  document.body.innerHTML = '<h1>Again</h1>';
  await probaraSnap('repeated');
});
