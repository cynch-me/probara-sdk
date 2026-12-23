import { getCurrentClient, type Client, type Integration } from '@probara/error-core';
import type { ReplayOptions } from './options.js';
import { createReplay, type Replay, type ReplayRecordingMode } from './replay.js';

export interface ReplayIntegration extends Integration {
  start(): void;
  startBuffering(): void;
  stop(options?: { flush?: boolean }): Promise<void>;
  flush(options?: { continueRecording?: boolean }): Promise<void>;
  getReplayId(onlyIfSampled?: boolean): string | undefined;
  getRecordingMode(): ReplayRecordingMode | undefined;
}

const replays = /* @__PURE__ */ new WeakMap<Client, ReplayIntegration>();

export function getReplay(): ReplayIntegration | undefined {
  const client = getCurrentClient();
  return client === undefined ? undefined : replays.get(client);
}

export function replayIntegration(options: ReplayOptions = {}): ReplayIntegration {
  let replay: Replay | undefined;
  const integration: ReplayIntegration = {
    name: 'Replay',
    setup(client) {
      if (typeof window === 'undefined') return;
      replay = createReplay(client, options);
      replays.set(client, integration);
    },
    processEvent: (event) => replay?.processEvent(event) ?? event,
    start() {
      replay?.start('session');
    },
    startBuffering() {
      replay?.start('buffer');
    },
    async stop({ flush } = {}) {
      await replay?.stop(flush);
    },
    async flush({ continueRecording = true } = {}) {
      if (replay?.mode() === undefined) replay?.start('session');
      else await replay.flush(continueRecording);
    },
    getReplayId: (onlyIfSampled = false) =>
      onlyIfSampled && replay?.mode() === 'buffer' ? undefined : replay?.id(),
    getRecordingMode: () => replay?.mode(),
  };
  return integration;
}
