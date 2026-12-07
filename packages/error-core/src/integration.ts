/**
 * Integrations and event processors: what changes, adds to or drops events between their capture
 * and their filters, sampling and `beforeSend`.
 */
import type { Client } from './client.js';
import type { EventHint, ProbaraEvent } from './types.js';

/** Changes an event, or drops it with `null`. */
export type EventProcessor = (event: ProbaraEvent, hint: EventHint) => ProbaraEvent | null;

/** A named part of the SDK, built in or added with the `integrations` option. */
export interface Integration {
  /** The name events list in `sdk.integrations`; one integration of a name is kept, the last given. */
  name: string;
  /** Called once with the client, when the SDK starts or the integration is added. */
  setup?(client: Client): void;
  /** Changes each event, or drops it with `null`, before the event processors run. */
  processEvent?(event: ProbaraEvent, hint: EventHint, client: Client): ProbaraEvent | null;
}

/** What the `integrations` option takes: a list, or a function of the default list. */
export type IntegrationsOption =
  readonly Integration[] | ((defaults: Integration[]) => Integration[]);

/**
 * The integrations the SDK runs: the defaults unless `defaultIntegrations` is false, then those of
 * `integrations`, the last of each name kept in its place.
 */
export function resolveIntegrations(
  defaults: readonly Integration[],
  options: {
    integrations?: IntegrationsOption;
    defaultIntegrations?: false | readonly Integration[];
  },
): Integration[] {
  const base =
    options.defaultIntegrations === false
      ? []
      : Array.isArray(options.defaultIntegrations)
        ? [...(options.defaultIntegrations as readonly Integration[])]
        : [...defaults];
  const given = options.integrations;
  const all = typeof given === 'function' ? given(base) : [...base, ...(given ?? [])];
  const byName = new Map<string, Integration>();
  for (const integration of all) {
    byName.delete(integration.name);
    byName.set(integration.name, integration);
  }
  return [...byName.values()];
}

/** A named integration with nothing to run: the SDK reads its presence to turn a built-in part on. */
export function builtIn(name: string): Integration {
  return { name };
}
