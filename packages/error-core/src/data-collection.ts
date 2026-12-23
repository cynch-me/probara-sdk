/** `true` collects every key but the secret ones, `false` none; the lists match part of a key. */
export type CollectBehavior = boolean | { allow: readonly string[] } | { deny: readonly string[] };

export type HttpBodyTarget =
  'incomingRequest' | 'outgoingRequest' | 'incomingResponse' | 'outgoingResponse';

export interface DataCollectionOptions {
  /** The user's email and IP address. */
  userInfo?: boolean;
  cookies?: CollectBehavior;
  httpHeaders?: CollectBehavior | { request?: CollectBehavior; response?: CollectBehavior };
  httpBodies?: readonly HttpBodyTarget[];
  urlQueryParams?: CollectBehavior;
  graphQL?: { document?: boolean; variables?: boolean };
  genAI?: { inputs?: boolean; outputs?: boolean };
  /** What `genAI` says unless given. */
  mcp?: { inputs?: boolean; outputs?: boolean };
  databaseQueryData?: boolean;
  queues?: boolean;
  stackFrameVariables?: CollectBehavior;
  /** Source lines sent before and after the line of a frame. */
  frameContextLines?: number;
}

export interface DataCollection {
  userInfo: boolean;
  cookies: CollectBehavior;
  httpHeaders: { request: CollectBehavior; response: CollectBehavior };
  httpBodies: readonly HttpBodyTarget[];
  urlQueryParams: CollectBehavior;
  graphQL: { document: boolean; variables: boolean };
  genAI: { inputs: boolean; outputs: boolean };
  mcp: { inputs: boolean; outputs: boolean };
  databaseQueryData: boolean;
  queues: boolean;
  stackFrameVariables: CollectBehavior;
  frameContextLines: number;
}

export const DEFAULT_FRAME_CONTEXT_LINES = 5;

type HeaderDirections = { request?: CollectBehavior; response?: CollectBehavior };

function isBehavior(
  value: CollectBehavior | HeaderDirections | undefined,
): value is CollectBehavior {
  return (
    typeof value === 'boolean' || (value !== undefined && ('allow' in value || 'deny' in value))
  );
}

/** What the SDK collects: nothing personal nor any content unless asked for. */
export function resolveDataCollection(
  given: DataCollectionOptions = {},
  sendDefaultPii = false,
): DataCollection {
  const headers: HeaderDirections = isBehavior(given.httpHeaders)
    ? { request: given.httpHeaders, response: given.httpHeaders }
    : (given.httpHeaders ?? {});
  const genAI = { inputs: given.genAI?.inputs ?? false, outputs: given.genAI?.outputs ?? false };
  return {
    userInfo: given.userInfo ?? sendDefaultPii,
    cookies: given.cookies ?? sendDefaultPii,
    httpHeaders: { request: headers.request ?? true, response: headers.response ?? true },
    httpBodies: given.httpBodies ?? [],
    urlQueryParams: given.urlQueryParams ?? true,
    graphQL: {
      document: given.graphQL?.document ?? false,
      variables: given.graphQL?.variables ?? false,
    },
    genAI,
    mcp: {
      inputs: given.mcp?.inputs ?? genAI.inputs,
      outputs: given.mcp?.outputs ?? genAI.outputs,
    },
    databaseQueryData: given.databaseQueryData ?? false,
    queues: given.queues ?? false,
    stackFrameVariables: given.stackFrameVariables ?? false,
    frameContextLines: given.frameContextLines ?? DEFAULT_FRAME_CONTEXT_LINES,
  };
}

/** Whether `behavior` lets the value of `key` be collected; secret keys are filtered apart. */
export function collects(behavior: CollectBehavior, key: string): boolean {
  if (typeof behavior === 'boolean') return behavior;
  const name = key.toLowerCase();
  const listed = (keys: readonly string[]): boolean =>
    keys.some((part) => name.includes(part.toLowerCase()));
  return 'allow' in behavior ? listed(behavior.allow) : !listed(behavior.deny);
}
