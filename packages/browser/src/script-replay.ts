import type { Integration, IntegrationsOption } from '@probara/error-core';
import { replayIntegration } from './replay/integration.js';
import { init as start, type BrowserOptions } from './sdk.js';

const isReplay = ({ name }: Integration): boolean => name === 'Replay';

function withReplay(given: IntegrationsOption = []): IntegrationsOption {
  const add = (integrations: readonly Integration[]): Integration[] =>
    integrations.some(isReplay) ? [...integrations] : [...integrations, replayIntegration()];
  return typeof given === 'function' ? (defaults) => add(given(defaults)) : add(given);
}

export function init(options: BrowserOptions): void {
  const { replaysSessionSampleRate, replaysOnErrorSampleRate, integrations } = options;
  const asked = replaysSessionSampleRate !== undefined || replaysOnErrorSampleRate !== undefined;
  start(asked ? { ...options, integrations: withReplay(integrations) } : options);
}
