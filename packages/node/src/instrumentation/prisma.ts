/** The operations and queries of Prisma, which asks a helper on `globalThis` to record its spans. */
import {
  getActiveSpan,
  type Attributes,
  type Client,
  type Integration,
  type RecordingSpan,
  type Scope,
} from '@probara/error-core';
import { callSpan, followPromise, type CallDescription } from './calls.js';
import { recordingClient } from './framework.js';
import { attempt, instrumentation } from './lifecycle.js';
import { describeSql, type SqlDialect } from './sql.js';

export interface PrismaIntegrationOptions {
  /** The names of the spans to leave out, such as `prisma:client:serialize`. */
  ignoreSpanTypes?: readonly (string | RegExp)[];
}

interface SpanRequest {
  name: string;
  /** Only of use to who works on Prisma. */
  internal?: boolean;
  attributes?: Attributes;
  /** What `getActiveContext` gave. */
  context?: Scope;
}

type Time = readonly [seconds: number, nanoseconds: number];

interface EngineSpan {
  id: string;
  parentId?: string | null;
  name: string;
  startTime: Time;
  endTime: Time;
  attributes?: Attributes;
}

/** What Prisma calls, whichever its version. */
interface TracingHelper {
  isEnabled(): boolean;
  getTraceParent(): string;
  getActiveContext(): Scope | undefined;
  dispatchEngineSpans(
    spans: readonly EngineSpan[],
    events?: readonly unknown[],
    emitLogEvent?: (event: unknown) => void,
  ): void;
  runInChildSpan(request: string | SpanRequest, run: (span?: RecordingSpan) => unknown): unknown;
}

/** Each version reads the key of its number first, and then the plain one. */
const KEYS = ['', 'V5_', 'V6_', 'V7_'].map((version) => `${version}PRISMA_INSTRUMENTATION`);
const NO_TRACE = '00-10-10-00';
const DIALECTS: Readonly<Record<string, SqlDialect>> = {
  mysql: 'mysql',
  sqlserver: 'mssql',
  mssql: 'mssql',
};

function describe(name: string, given: Attributes = {}): CallDescription {
  const {
    'db.system': legacySystem,
    'db.statement': statement,
    'db.query.text': text = statement,
    ...rest
  } = given;
  const attributes: Attributes = { ...rest, 'sentry.origin': 'auto.db.prisma' };
  if (typeof text !== 'string') return { name, op: 'prisma', attributes };
  const named = attributes['db.system.name'] ?? legacySystem;
  const system = typeof named === 'string' ? named : 'other_sql';
  const query = describeSql(text, DIALECTS[system] ?? 'standard');
  return {
    name,
    op: 'db',
    attributes: {
      ...attributes,
      'sentry.kind': 'client',
      'db.system.name': system,
      'db.query.text': query.text,
      'db.query.summary': query.summary,
      'db.operation.name': query.operation,
      'db.collection.name': query.collection,
    },
  };
}

class Helper implements TracingHelper {
  readonly #client: Client;
  readonly #ignored: readonly (string | RegExp)[];

  constructor(client: Client, { ignoreSpanTypes = [] }: PrismaIntegrationOptions) {
    this.#client = client;
    this.#ignored = ignoreSpanTypes;
  }

  #isIgnored(name: string): boolean {
    return this.#ignored.some((one) => (typeof one === 'string' ? one === name : one.test(name)));
  }

  isEnabled(): boolean {
    return recordingClient() === this.#client;
  }

  getTraceParent(): string {
    const context = attempt(() => getActiveSpan()?.spanContext());
    return context === undefined ? NO_TRACE : `00-${context.traceId}-${context.spanId}-01`;
  }

  getActiveContext(): Scope | undefined {
    return this.isEnabled() ? this.#client.scope : undefined;
  }

  dispatchEngineSpans(
    spans: readonly EngineSpan[],
    events: readonly unknown[] = [],
    emitLogEvent?: (event: unknown) => void,
  ): void {
    attempt(() => {
      this.#recordEngine(spans);
    });
    if (emitLogEvent !== undefined) for (const event of events) emitLogEvent(event);
  }

  /** Each span under its parent, which may come after it, and those without one under the active one. */
  #recordEngine(spans: readonly EngineSpan[]): void {
    const { scopes } = this.#client.telemetry;
    const byId = new Map(spans.map((span) => [span.id, span]));
    const recorded = new Map<string, RecordingSpan | undefined>();
    const record = (engine: EngineSpan): RecordingSpan | undefined => {
      if (recorded.has(engine.id)) return recorded.get(engine.id);
      recorded.set(engine.id, undefined);
      const owner = byId.get(engine.parentId ?? '');
      const parent = owner === undefined ? undefined : record(owner);
      const start = () =>
        this.#isIgnored(engine.name)
          ? undefined
          : callSpan(this.#client, () => ({
              ...describe(engine.name, engine.attributes),
              startTime: engine.startTime,
            }));
      const span =
        parent === undefined
          ? start()
          : scopes.run(scopes.forkThrough().setActiveSpan(parent), start);
      recorded.set(engine.id, span ?? parent);
      return span ?? parent;
    };
    for (const span of spans) record(span);
    for (const { id, endTime } of spans) recorded.get(id)?.end(endTime);
  }

  runInChildSpan(request: string | SpanRequest, run: (span?: RecordingSpan) => unknown): unknown {
    const { name, internal, attributes, context } =
      typeof request === 'string' ? { name: request } : (request as Partial<SpanRequest>);
    const fullName = `prisma:client:${String(name)}`;
    const { scopes } = this.#client.telemetry;
    const child = (): unknown => {
      if (internal === true || this.#isIgnored(fullName)) return run();
      const span = callSpan(this.#client, () => describe(fullName, attributes));
      return span === undefined ? run() : followPromise(this.#client, span, () => run(span));
    };
    return context === undefined ? child() : scopes.run(context, child);
  }
}

/**
 * Records the operations of Prisma and the queries they make, without their values. On by default
 * while tracing is; add it to leave spans out.
 */
export function prismaIntegration(options: PrismaIntegrationOptions = {}): Integration {
  return instrumentation('Prisma', (client) => {
    const holder = globalThis as unknown as Record<string, { helper: TracingHelper } | undefined>;
    const own = { helper: new Helper(client, options) };
    const taken = KEYS.filter((key) => holder[key] === undefined);
    for (const key of taken) holder[key] = own;
    return () => {
      for (const key of taken) if (holder[key] === own) Reflect.deleteProperty(holder, key);
    };
  });
}
