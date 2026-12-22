/** The integrations of the HTTP requests a process serves and makes. */
import type { Client, Integration } from '@probara/error-core';
import { instrumentHttpClient, type HttpClientOptions } from './http-client.js';
import { instrumentIncoming, type IncomingOptions } from './incoming.js';
import { instrumentation } from './lifecycle.js';
import type { OutgoingOptions } from './outgoing.js';
import { instrumentUndici } from './undici.js';

export interface HttpIntegrationOptions extends IncomingOptions, HttpClientOptions {}

export type NodeFetchIntegrationOptions = OutgoingOptions;

/**
 * The requests served by this process, each in a scope and a trace of its own, and those made with
 * `node:http` and `node:https`. On by default; add it to configure it.
 */
export function httpIntegration(options: HttpIntegrationOptions = {}): Integration {
  return instrumentation('Http', (client: Client) => {
    const stopServing = instrumentIncoming(client, options);
    const stopRequesting = instrumentHttpClient(client, options);
    return () => {
      stopServing();
      stopRequesting();
    };
  });
}

/** The requests made with `fetch` and undici. On by default; add it to configure it. */
export function nodeFetchIntegration(options: NodeFetchIntegrationOptions = {}): Integration {
  return instrumentation('NodeFetch', (client: Client) => instrumentUndici(client, options));
}
