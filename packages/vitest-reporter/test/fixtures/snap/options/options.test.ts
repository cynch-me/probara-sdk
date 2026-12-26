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

it('refuses an element nobody sees, by its selector', async () => {
  document.body.innerHTML =
    '<b style="display: block; width: 0; height: 0"></b><i style="display: none">Gone</i>';
  const refused = (element: string) =>
    expect(probaraSnap(element, { element, padding: 4, timeout: 300 })).rejects;
  await refused('b').toThrow('element "b"');
  await refused('i').toThrow('element "i"');
  await refused('u').toThrow('"u"');
});

it('captures what its containers let see of an element, scrolled into view', async () => {
  document.body.innerHTML = `
    <div id="list" style="width: 200px; height: 50px; overflow: hidden">
      <div style="height: 300px"></div>
      <p id="row" style="margin: 0; width: 180px; height: 20px; background: blue"></p>
      <div style="height: 300px"></div>
    </div>
    <div style="width: 50px; height: 20px; overflow: hidden">
      <p id="cut" style="margin: 0; width: 200px; height: 100px; background: blue"></p>
    </div>`;
  await probaraSnap('row', { element: '#row' });
  await probaraSnap('cut', { element: '#cut' });
  expect(document.querySelector('#list')?.scrollTop).toBe(0);
});

it('captures what does not fit in its frame', async () => {
  const size = [innerWidth, innerHeight];
  for (const color of ['red', 'blue']) {
    document.body.innerHTML = `
      <div style="height: 1500px"></div>
      <div id="wide" style="width: 1200px; display: flex; justify-content: end">
        <i style="width: 40px; height: 40px; background: ${color}"></i>
      </div>`;
    const before = document.documentElement.outerHTML;

    await probaraSnap(`whole ${color}`, { fullPage: true });
    await probaraSnap(`wide ${color}`, { element: '#wide' });

    expect(document.documentElement.outerHTML).toBe(before);
    expect([innerWidth, innerHeight]).toEqual(size);
  }
});

it('takes its screenshots again when it is repeated', { repeats: 1 }, async () => {
  document.body.innerHTML = '<h1>Again</h1>';
  await probaraSnap('repeated');
});
