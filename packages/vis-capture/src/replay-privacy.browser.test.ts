import { EventType, IncrementalSource } from '@rrweb/types';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createReplayPrivacy,
  createReplayRecorder,
  type ReplayEvent,
  type ReplayPrivacyOptions,
  type ReplayRecorder,
} from './replay.js';

const EVERYTHING: ReplayPrivacyOptions = {
  maskAllText: true,
  maskAllInputs: true,
  blockAllMedia: true,
};
const NOTHING: ReplayPrivacyOptions = {
  maskAllText: false,
  maskAllInputs: false,
  blockAllMedia: false,
};

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function mount(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  cleanups.push(() => {
    root.remove();
  });
  return root;
}

const find = (root: ParentNode, selector: string): HTMLElement => {
  const element = root.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`nothing matches ${selector}`);
  return element;
};

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

function record(options: ReplayPrivacyOptions) {
  const recorder: ReplayRecorder = createReplayRecorder({ mode: 'full' });
  const privacy = createReplayPrivacy(options, recorder);
  const events: ReplayEvent[] = [];
  recorder.watch({
    event(event) {
      const kept: object | null = privacy.event(event);
      if (kept !== null) events.push(kept as ReplayEvent);
    },
  });
  recorder.start();
  cleanups.push(() => {
    recorder.stop();
  });
  return {
    recorder,
    privacy,
    events,
    text: () => JSON.stringify(events),
    raw: () => JSON.stringify(recorder.events()),
  };
}

interface Recorded {
  id: number;
  tagName?: string;
  attributes?: Record<string, unknown>;
  textContent?: string;
  childNodes?: Recorded[];
}

function recordedNode(events: readonly ReplayEvent[], id: number): Recorded | undefined {
  const search = (node: Recorded): Recorded | undefined => {
    if (node.id === id) return node;
    for (const child of node.childNodes ?? []) {
      const found = search(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const snapshot = events.find((event) => event.type === EventType.FullSnapshot);
  return snapshot === undefined ? undefined : search((snapshot.data as { node: Recorded }).node);
}

describe('the privacy of a session replay', () => {
  it('masks every text, input and labelling attribute and blocks media, and leaves the recorder whole', () => {
    const root = mount(`
      <style>.price { color: red }</style>
      <p class="price">Total 42</p>
      <a href="/help" title="Secret hint" aria-label="Secret label">Help</a>
      <input id="name" placeholder="Secret placeholder" value="Ada" />
      <input id="pay" type="submit" value="Pay now" />
      <textarea id="note">Secret note</textarea>
      <img id="photo" src="/secret.png" alt="Secret photo" style="width:30px;height:20px" />
      <svg id="chart"><text>Secret chart</text></svg>`);
    const { events, text, raw, recorder } = record(EVERYTHING);
    for (const hidden of ['Total', 'Secret', 'Help', 'Ada', 'Pay now', 'secret.png']) {
      expect(text()).not.toContain(hidden);
    }
    expect(text()).toContain('***** **');
    expect(text()).toContain('.price');
    expect(raw()).toContain('Total 42');
    const node = (selector: string) => recordedNode(events, recorder.idOf(find(root, selector)));
    expect(node('#name')?.attributes).toMatchObject({
      value: '***',
      placeholder: '****** ***********',
    });
    expect(node('#pay')?.attributes?.['value']).toBe('*** ***');
    expect(node('#photo')).toMatchObject({
      attributes: { rr_width: '30px', rr_height: '20px' },
      childNodes: [],
      needBlock: true,
    });
    expect(node('#chart')?.childNodes).toEqual([]);
  });

  it('shows what the application unmasks, never a password', async () => {
    const root = mount(`
      <p id="open">Public <b>words</b> <i id="closed">private words</i></p>
      <input id="name" value="Ada" />
      <input id="secret" type="password" value="hunter2" />
      <img id="logo" src="/logo.png" />`);
    const { events, text, recorder } = record({
      ...EVERYTHING,
      unmask: ['#open', '#name', '#secret'],
      mask: ['#closed'],
      unblock: ['#logo'],
    });
    const name = find(root, '#name') as HTMLInputElement;
    expect(text()).toContain('Public ');
    expect(text()).toContain('words');
    expect(text()).not.toContain('private');
    expect(text()).toContain('/logo.png');
    expect(recordedNode(events, recorder.idOf(name))?.attributes?.['value']).toBe('Ada');
    name.value = 'Ada Lovelace';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    const secret = find(root, '#secret') as HTMLInputElement;
    secret.value = 'hunter3';
    secret.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(text()).toContain('Ada Lovelace');
    expect(text()).not.toContain('hunter');
  });

  it('masks only what is named once the defaults are off, across shadow roots', async () => {
    const root = mount('<p id="plain">Plain words</p><div id="host" class="private"></div>');
    const shadow = find(root, '#host').attachShadow({ mode: 'open' });
    shadow.innerHTML = '<p id="inner">Shadow words</p>';
    const { text } = record({
      ...NOTHING,
      mask: ['.private'],
      maskFn: (value) => `<${String(value.length)}>`,
    });
    expect(text()).toContain('Plain words');
    expect(text()).not.toContain('Shadow words');
    expect(text()).toContain('<12>');
    find(shadow, '#inner').textContent = 'Later shadow words';
    await settle();
    expect(text()).not.toContain('Later shadow');
    expect(text()).toContain('<18>');
  });

  it('holds for what the page adds and changes later, and drops what happens inside a blocked element', async () => {
    const root = mount(
      '<div id="list"></div><div id="map"><span>Here</span></div><input id="skip" />',
    );
    const { text, events } = record({ ...EVERYTHING, block: ['#map'], ignore: ['#skip'] });
    const before = events.length;
    const list = find(root, '#list');
    list.innerHTML = '<p title="Added hint">Added words</p>';
    await settle();
    (list.firstChild?.firstChild as Text).data = 'Changed words';
    find(list, 'p').setAttribute('aria-label', 'Changed label');
    await settle();
    const map = find(root, '#map');
    find(map, 'span').textContent = 'Moved';
    map.setAttribute('data-place', 'Madrid');
    const skipped = find(root, '#skip') as HTMLInputElement;
    skipped.value = 'typed';
    skipped.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    for (const hidden of ['Added', 'Changed', 'Here', 'Moved', 'Madrid', 'typed']) {
      expect(text()).not.toContain(hidden);
    }
    const sources = events
      .slice(before)
      .map((event) => (event.data as { source?: IncrementalSource }).source);
    expect(sources).toEqual([IncrementalSource.Mutation, IncrementalSource.Mutation]);
  });

  it('describes an element as the replay shows it', () => {
    const root = mount(`
      <button id="add" class="big" title="Secret" data-testid="add-to-cart">Add <i>two</i><img src="/a.png" /></button>
      <button id="open">Add three</button>`);
    const { privacy, recorder } = record({ ...EVERYTHING, unmask: ['#open'] });
    const add = find(root, '#add');
    expect(privacy.describe(add)).toEqual({
      id: recorder.idOf(add),
      tagName: 'button',
      textContent: '*** ***',
      attributes: { id: 'add', class: 'big', title: '******', testId: 'add-to-cart' },
    });
    expect(privacy.describe(find(root, '#open'))?.textContent).toBe('Add three');
    expect(privacy.describe(document.createElement('p'))).toBeNull();
  });

  it('refuses a selector that is not valid CSS, instead of leaving its elements in sight', () => {
    const recorder = createReplayRecorder({ mode: 'full' });
    expect(() => createReplayPrivacy({ ...EVERYTHING, mask: ['p['] }, recorder)).toThrow(TypeError);
  });
});
