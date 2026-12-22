import { typedAttributes, type Attributes, type TypedAttributes } from './attributes.js';
import type { Client } from './client.js';
import type { EnvelopeItem } from './envelope.js';
import type { Scope } from './scope.js';
import type { TelemetryHost } from './telemetry-host.js';
import type { Quantities } from './transport.js';

const PAYLOAD_VERSION = 2;

/** `attributes` of the scopes `scope` is in, the nearest winning. */
function scopeAttributes({ scopes }: TelemetryHost, scope: Scope): Attributes {
  return {
    ...scopes.global.getAttributes(),
    ...scopes.isolationOf(scope).getAttributes(),
    ...scope.getAttributes(),
  };
}

/** What every span, log and metric says about the SDK, the app and the user, under its own. */
export function commonAttributes(host: TelemetryHost, scope: Scope): Attributes {
  const { options, scopes } = host;
  const user = scope.getUser() ?? scopes.isolationOf(scope).getUser() ?? scopes.global.getUser();
  const personal = host.dataCollection.userInfo;
  const replayId = host.replay()?.replayId();
  return {
    'sentry.sdk.name': options.sdk.name,
    'sentry.sdk.version': options.sdk.version,
    'sentry.release': options.release,
    'sentry.environment': options.environment,
    'user.id': user?.id,
    'user.name': user?.username,
    'user.email': personal ? user?.email : undefined,
    'user.ip_address': personal ? user?.ip_address : undefined,
    'sentry.replay_id': replayId,
    'sentry._internal.replay_is_buffering':
      replayId !== undefined && host.replay()?.buffering() === true ? true : undefined,
    ...scopeAttributes(host, scope),
  };
}

/** `base` with `own` over it, but for the keys `own` leaves undefined. */
export function overlaid(base: Attributes, own: Attributes): Attributes {
  const out = { ...base };
  for (const [key, value] of Object.entries(own)) if (value !== undefined) out[key] = value;
  return out;
}

export function wireAttributes(
  host: TelemetryHost,
  attributes: Attributes,
  describe: boolean,
): TypedAttributes {
  return typedAttributes(attributes, host.clean, describe);
}

/** `item` as JSON; `undefined` when a callback of the app gave it a value that has none. */
export function writtenItem(item: unknown): string | undefined {
  try {
    return JSON.stringify(item);
  } catch {
    return undefined;
  }
}

/** The item that carries `items`, each one already written, together. */
export function containerItem(
  host: TelemetryHost,
  type: 'span' | 'log' | 'trace_metric',
  items: readonly string[],
  quantities: Quantities,
): EnvelopeItem {
  const format = { span: 'span.v2', log: 'log', trace_metric: 'trace-metric' }[type];
  const settings =
    host.options.platform === 'browser'
      ? {
          ingest_settings: {
            infer_ip: host.dataCollection.userInfo ? 'auto' : 'never',
            infer_user_agent: 'auto',
          },
        }
      : {};
  return {
    header: {
      type,
      item_count: items.length,
      content_type: `application/vnd.sentry.items.${format}+json`,
    },
    payload: `${JSON.stringify({ version: PAYLOAD_VERSION, ...settings }).slice(0, -1)},"items":[${items.join(',')}]}`,
    quantities,
  };
}

const sequences = /* @__PURE__ */ new WeakMap<Client, { ms: number; next: number }>();

/** The place of a log or metric among those of the same millisecond. */
export function nextSequence(client: Client, timestamp: number): number {
  const ms = Math.floor(timestamp * 1000);
  const last = sequences.get(client);
  const sequence = last?.ms === ms ? last.next : 0;
  sequences.set(client, { ms, next: sequence + 1 });
  return sequence;
}
