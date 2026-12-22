import type { Client } from './client.js';

let current: Client | undefined;

/** The client the tracing, logs and metrics functions send with. */
export function getCurrentClient(): Client | undefined {
  return current;
}

export function setCurrentClient(client: Client | undefined): void {
  current = client;
}
