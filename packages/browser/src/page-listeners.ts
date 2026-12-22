/** How an integration follows the page its client reports, without a patch or listener of its own. */
import { getCurrentClient, type Client, type Span } from '@probara/error-core';
import type { HeaderPropagationOptions } from '@probara/vis-capture';

type RequestHooks = Extract<HeaderPropagationOptions, { headers: unknown }>;
/** A `fetch` or XHR request of the page; the same object names it when it starts and ends. */
export type PageRequest = Parameters<RequestHooks['headers']>[2];
export type PageRequestEnd = Parameters<NonNullable<RequestHooks['onEnd']>>[1];

export interface PageListener {
  /** The SDK runs: spans can start. */
  start(): void;
  /** The page's URL changed. `true` when the listener decides what trace follows. */
  navigated?(): boolean;
  /** Returns the span of the request, which its headers then name. */
  requestStarted?(request: PageRequest): Span | undefined;
  requestEnded?(request: PageRequest, end: PageRequestEnd): void;
  /** The page is hidden, or left for good, and what was recorded is about to be sent. */
  hidden?(leaving: boolean): void;
  /** The SDK stops. */
  stop?(): void;
}

const listeners = /* @__PURE__ */ new WeakMap<Client, PageListener[]>();

export function listenToPage(client: Client, listener: PageListener): void {
  const known = listeners.get(client) ?? [];
  listeners.set(client, known);
  known.push(listener);
  if (getCurrentClient() === client) listener.start();
}

/** Calls each listener of `client`; one that throws never reaches the page nor the others. */
export function tellPage(client: Client, call: (listener: PageListener) => void): void {
  for (const listener of listeners.get(client) ?? []) {
    try {
      call(listener);
    } catch {
      if (!globalThis.__PROBARA_NO_DEBUG__)
        client.telemetry.options.log?.('An integration failed to follow the page');
    }
  }
}
