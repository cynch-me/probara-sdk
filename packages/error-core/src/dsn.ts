/** Where an SDK sends its events: read from `https://<key>@<host>/1`. */
export interface Dsn {
  /** The project's public ingest key. */
  key: string;
  /** The scheme, host and port of the Probara API. */
  origin: string;
  /** The envelope endpoint, the key in its query. */
  endpoint: string;
  /** The organization its host names, as `o<id>.` does. */
  orgId?: string;
}

const DSN = /^(https?):\/\/([^@/\s?#]+)@([^/\s?#@]+)(\/[^\s?#]*)?$/i;
const TRAILING_PROJECT_ID = /\/\d+$/;
const ORG_HOST = /^o(\d+)\./i;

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
    endpoint: `${origin}${base}/api/v1/public/errors/envelope?key=${encodeURIComponent(key)}`,
    ...(orgId === undefined ? {} : { orgId }),
  };
}
