/** Where an SDK sends its events: read from `https://<key>@<host>/1`. */
export interface Dsn {
  /** The project's public ingest key. */
  key: string;
  /** The scheme, host and port of the Probara API. */
  origin: string;
  /** The envelope endpoint, the key in its query. */
  endpoint: string;
  /** Where OpenTelemetry exporters send their spans. */
  otlpTraces: string;
  /** The organization its host names, as `o<id>.` does. */
  orgId?: string;
}

const DSN = /^(https?):\/\/([^@/\s?#]+)@([^/\s?#@]+)(\/[^\s?#]*)?$/i;
const TRAILING_PROJECT_ID = /\/\d+$/;
const ORG_HOST = /^o(\d+)\./i;

/** What an OpenTelemetry exporter needs to send its spans to the project. */
export interface OtlpEndpoint {
  url: string;
  headers: Record<string, string>;
}

/** The DSN `dsn` names; `null` when it is not an http(s) URL with a key. */
export function parseDsn(dsn: string): Dsn | null {
  const match = DSN.exec(dsn.trim());
  if (match === null) return null;
  const [, scheme = '', key = '', host = '', path = ''] = match;
  const origin = `${scheme.toLowerCase()}://${host}`;
  const orgId = ORG_HOST.exec(host)?.[1];
  const base = path.replace(/\/+$/, '').replace(TRAILING_PROJECT_ID, '');
  return {
    key,
    origin,
    otlpTraces: `${origin}${base}/api/1/integration/otlp/v1/traces`,
    endpoint: `${origin}${base}/api/v1/public/errors/envelope?key=${encodeURIComponent(key)}`,
    ...(orgId === undefined ? {} : { orgId }),
  };
}

/** Where an OpenTelemetry exporter sends its spans, and with what; `undefined` for a wrong DSN. */
export function getOtlpTracesEndpoint(dsn: string): OtlpEndpoint | undefined {
  const parsed = parseDsn(dsn);
  if (parsed === null) return undefined;
  return {
    url: parsed.otlpTraces,
    headers: { 'x-sentry-auth': `sentry sentry_key=${parsed.key}` },
  };
}
