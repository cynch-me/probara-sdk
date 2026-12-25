/** The client of core a command calls Probara with, over the seams of the CLI. */
import { createClient, type ProbaraClient, type ResolvedConfig } from '@probara/core';
import type { CommandContext } from './context.js';

export function clientFor(
  config: ResolvedConfig,
  { io, logger }: CommandContext,
  clientName: string,
  maxRetries = config.maxRetries,
): ProbaraClient {
  return createClient({
    baseUrl: config.baseUrl,
    apiToken: config.apiToken,
    timeoutMs: config.timeoutMs,
    maxRetries,
    clientName,
    logger,
    ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
    ...(io.sleep === undefined ? {} : { sleep: io.sleep }),
    ...(io.now === undefined ? {} : { now: () => io.now?.().getTime() ?? Date.now() }),
  });
}
