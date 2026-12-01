/**
 * The replay recorder started inside a zone.js zone, as an Angular app on zone.js starts it: the
 * page's DOM changes never run code in that zone, which Angular answers with change detection, so a
 * template that touches the DOM on every check would never let the page rest.
 */
import 'zone.js';
import { EventType, IncrementalSource } from '@rrweb/types';
import { expect, it } from 'vitest';
import { createReplayRecorder, REPLAY_BUDGET, type ReplayRecorder } from './replay.js';

it('never enters the zone it started in when the page changes', async () => {
  let entered = 0;
  const app = Zone.current.fork({
    name: 'app',
    onInvoke(parent, _current, target, callback, applyThis, applyArgs, source) {
      entered += 1;
      const result: unknown = parent.invoke(target, callback, applyThis, applyArgs, source);
      return result;
    },
  });
  const recorder = app.run<ReplayRecorder>(() => {
    const started = createReplayRecorder({ mode: 'rolling', budget: REPLAY_BUDGET });
    started.start();
    return started;
  });
  entered = 0;
  const root = document.createElement('div');
  document.body.append(root);
  for (let change = 0; change < 5; change += 1) {
    root.append(document.createElement('p'));
    root.setAttribute('data-change', String(change));
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  recorder.stop();
  root.remove();
  const mutations = recorder
    .events()
    .filter(
      (event) =>
        event.type === EventType.IncrementalSnapshot &&
        (event.data as { source?: number }).source === IncrementalSource.Mutation,
    );
  expect(mutations.length).toBeGreaterThan(0);
  expect(entered).toBe(0);
});
