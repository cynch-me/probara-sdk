import { serializeEnvelope, type EnvelopeItem } from './envelope.js';

export const DATA_CATEGORIES = [
  'error',
  'replay',
  'session',
  'feedback',
  'client_report',
  'monitor',
  'transaction',
  'span',
  'log_item',
  'log_byte',
  'trace_metric',
  'trace_metric_byte',
  'profile',
  'profile_chunk',
  'attachment',
  'security',
  'internal',
  'default',
  'unknown',
] as const;

export type DataCategory = (typeof DATA_CATEGORIES)[number];

/** The categories counted in bytes, not in items. */
export const BYTE_CATEGORIES: readonly DataCategory[] = Object.freeze([
  'log_byte',
  'trace_metric_byte',
  'attachment',
]);

export type DiscardReason =
  | 'queue_overflow'
  | 'cache_overflow'
  | 'ratelimit_backoff'
  | 'network_error'
  | 'sample_rate'
  | 'before_send'
  | 'event_processor'
  | 'send_error'
  | 'internal_sdk_error'
  | 'buffer_overflow'
  | 'no_parent_span'
  | 'ignored'
  | 'callback_error';

/** How many items or bytes of each category something holds. */
export type Quantities = Partial<Record<DataCategory, number>>;

export interface DiscardedEvents {
  reason: DiscardReason;
  category: DataCategory;
  quantity: number;
}

export interface TransportResponse {
  status: number;
  retryAfter?: string | null;
  rateLimits?: string | null;
  body?: unknown;
}

export type SendRequest = (body: Uint8Array<ArrayBuffer>) => Promise<TransportResponse>;

export interface StoredEnvelope {
  body: Uint8Array<ArrayBuffer>;
  categories: DataCategory[];
  attempts: number;
  /** How many items or bytes of each category it holds: one for each time it is listed unless given. */
  quantities?: Quantities;
}

export interface EnvelopeStore {
  push(entry: StoredEnvelope): Promise<boolean>;
  unshift(entry: StoredEnvelope): Promise<void>;
  shift(): Promise<StoredEnvelope | undefined>;
}

export type Schedule = (callback: () => void, ms: number) => () => void;

export const MAX_IN_FLIGHT_ENVELOPES = 30;
/** How many of them may hold spans, logs or metrics, so that errors always find room. */
export const MAX_IN_FLIGHT_TELEMETRY = 20;
export const MAX_SEND_ATTEMPTS = 5;
export const RETRY_BASE_DELAY_MS = 1000;
export const RETRY_MAX_DELAY_MS = 60_000;
export const DEFAULT_RATE_LIMIT_MS = 60_000;
export const MAX_QUEUED_ENVELOPES = 30;
export const MAX_QUEUED_BYTES = 5 * 1024 * 1024;

const CATEGORIES_OF_ITEM: Record<string, readonly DataCategory[]> = {
  event: ['error'],
  replay: ['replay'],
  replay_offer: ['replay'],
  session: ['session'],
  sessions: ['session'],
  feedback: ['feedback'],
  client_report: ['client_report'],
  check_in: ['monitor'],
  attachment: ['attachment'],
  transaction: ['transaction'],
  span: ['span'],
  log: ['log_item', 'log_byte'],
  trace_metric: ['trace_metric', 'trace_metric_byte'],
  profile: ['profile'],
  profile_chunk: ['profile_chunk'],
};

function quantitiesOf(item: EnvelopeItem): Quantities {
  if (item.quantities !== undefined) return item.quantities;
  const quantity =
    item.header.type === 'attachment' && item.payload.length > 0 ? item.payload.length : 1;
  const categories = CATEGORIES_OF_ITEM[item.header.type] ?? ['error'];
  return Object.fromEntries(categories.map((category) => [category, quantity]));
}

function entriesOf(quantities: Quantities): [DataCategory, number][] {
  return Object.entries(quantities) as [DataCategory, number][];
}

function isCategory(name: string): name is DataCategory {
  return (DATA_CATEGORIES as readonly string[]).includes(name);
}

export type RateLimits = Partial<Record<DataCategory | 'all', number>>;

export function parseRateLimits(header: string, now: number): RateLimits {
  const limits: RateLimits = {};
  const extend = (category: DataCategory | 'all', until: number): void => {
    limits[category] = Math.max(limits[category] ?? 0, until);
  };
  for (const entry of header.split(',')) {
    const [retryAfter = '', categories = ''] = entry.trim().split(':');
    const seconds = Number.parseInt(retryAfter, 10);
    const until = now + (Number.isNaN(seconds) ? DEFAULT_RATE_LIMIT_MS : seconds * 1000);
    if (categories.trim() === '') {
      extend('all', until);
      continue;
    }
    for (const category of categories.split(';')) {
      const name = category.trim();
      if (isCategory(name)) extend(name, until);
    }
  }
  return limits;
}

export function retryAfterMs(value: string | null | undefined, now: number): number {
  if (value === null || value === undefined || value.trim() === '') return DEFAULT_RATE_LIMIT_MS;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? DEFAULT_RATE_LIMIT_MS : Math.max(0, date - now);
}

export function createMemoryStore(
  limits: { maxEnvelopes?: number; maxBytes?: number } = {},
): EnvelopeStore {
  const maxEnvelopes = limits.maxEnvelopes ?? MAX_QUEUED_ENVELOPES;
  const maxBytes = limits.maxBytes ?? MAX_QUEUED_BYTES;
  const entries: StoredEnvelope[] = [];
  const bytes = (): number => entries.reduce((sum, entry) => sum + entry.body.length, 0);
  return {
    push(entry) {
      if (entries.length >= maxEnvelopes || bytes() + entry.body.length > maxBytes) {
        return Promise.resolve(false);
      }
      entries.push(entry);
      return Promise.resolve(true);
    },
    unshift(entry) {
      entries.unshift(entry);
      return Promise.resolve();
    },
    shift: () => Promise.resolve(entries.shift()),
  };
}

interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

export function defaultSchedule(callback: () => void, ms: number): () => void {
  const timers = globalThis as unknown as Timers;
  const timer = timers.setTimeout(callback, ms);
  (timer as { unref?: () => void } | null)?.unref?.();
  return () => {
    timers.clearTimeout(timer);
  };
}

export interface TransportOptions {
  request: SendRequest;
  record: (reason: DiscardReason, category: DataCategory, quantity?: number) => void;
  store: EnvelopeStore;
  /** Where the envelopes of spans, logs and metrics wait, apart from the others. */
  telemetryStore: EnvelopeStore;
  /** Called when an envelope left, so that what was held back can follow. */
  onRoom: () => void;
  schedule: Schedule;
  now: () => number;
  random: () => number;
  isOnline?: () => boolean;
}

export interface Transport {
  /** `persist: false` drops an envelope that failed, instead of keeping it for a retry. */
  send(
    header: Record<string, unknown>,
    items: readonly EnvelopeItem[],
    options?: { persist?: boolean; telemetry?: boolean },
  ): Promise<TransportResponse | undefined>;
  /** Whether spans, logs and metrics have to wait for an envelope to leave. */
  isBusy(): boolean;
  drain(): Promise<void>;
  isLimited(category: DataCategory): boolean;
  stop(): void;
}

type Outcome = { kind: 'sent'; response: TransportResponse } | { kind: 'failed'; network: boolean };

export function createTransport(options: TransportOptions): Transport {
  let limits: RateLimits = {};
  let inFlight = 0;
  let failures = 0;
  let cancelDrain: (() => void) | undefined;
  let draining: Promise<void> | undefined;
  let stopped = false;

  function isLimited(category: DataCategory): boolean {
    const until = Math.max(limits[category] ?? 0, limits.all ?? 0);
    return until > options.now();
  }

  function updateLimits(response: TransportResponse): void {
    const now = options.now();
    let next: RateLimits | undefined;
    if (typeof response.rateLimits === 'string' && response.rateLimits.trim() !== '') {
      next = parseRateLimits(response.rateLimits, now);
    } else if (response.status === 429) {
      next = { all: now + retryAfterMs(response.retryAfter, now) };
    }
    if (next === undefined) return;
    const merged: RateLimits = { ...limits };
    for (const [category, until] of Object.entries(next) as [keyof RateLimits, number][]) {
      merged[category] = Math.max(merged[category] ?? 0, until);
    }
    limits = merged;
  }

  function recordAll(reason: DiscardReason, entry: StoredEnvelope): void {
    if (entry.categories.includes('client_report')) return;
    if (entry.quantities === undefined) {
      for (const category of entry.categories) options.record(reason, category);
      return;
    }
    for (const [category, quantity] of entriesOf(entry.quantities)) {
      options.record(reason, category, quantity);
    }
  }

  async function attempt(entry: StoredEnvelope): Promise<Outcome> {
    let response: TransportResponse;
    try {
      response = await options.request(entry.body);
    } catch {
      return { kind: 'failed', network: true };
    }
    updateLimits(response);
    if (response.status >= 500) return { kind: 'failed', network: false };
    if (response.status === 413) recordAll('send_error', entry);
    return { kind: 'sent', response };
  }

  function backoff(): number {
    const exponential = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** failures);
    return Math.round(exponential / 2 + (exponential / 2) * options.random());
  }

  function scheduleDrain(ms: number): void {
    if (stopped || cancelDrain !== undefined) return;
    cancelDrain = options.schedule(() => {
      cancelDrain = undefined;
      void drain();
    }, ms);
  }

  async function keep(
    entry: StoredEnvelope,
    store: EnvelopeStore,
    network: boolean,
    first: boolean,
  ): Promise<void> {
    entry.attempts += 1;
    if (entry.categories.includes('client_report')) return;
    if (entry.attempts >= MAX_SEND_ATTEMPTS) {
      recordAll(network ? 'network_error' : 'send_error', entry);
      return;
    }
    if (first) {
      const stored = await store.push(entry).catch(() => false);
      if (!stored) {
        recordAll('cache_overflow', entry);
        return;
      }
    } else {
      await store.unshift(entry).catch(() => undefined);
    }
    scheduleDrain(backoff());
    failures += 1;
  }

  /** Sends what `store` holds; `false` when the server or the network failed. */
  async function drainStore(store: EnvelopeStore): Promise<boolean> {
    for (;;) {
      if (options.isOnline?.() === false) return false;
      const entry = await store.shift().catch(() => undefined);
      if (entry === undefined) return true;
      if (entry.categories.some(isLimited)) {
        if (store === options.telemetryStore) {
          recordAll('ratelimit_backoff', entry);
          continue;
        }
        await store.unshift(entry).catch(() => undefined);
        scheduleDrain(DEFAULT_RATE_LIMIT_MS);
        return true;
      }
      const outcome = await attempt(entry);
      if (outcome.kind === 'failed') {
        await keep(entry, store, outcome.network, false);
        return false;
      }
      failures = 0;
    }
  }

  async function drainOnce(): Promise<void> {
    if ((await drainStore(options.store)) && (await drainStore(options.telemetryStore))) {
      failures = 0;
    }
  }

  function drain(): Promise<void> {
    cancelDrain?.();
    cancelDrain = undefined;
    draining ??= drainOnce().finally(() => {
      draining = undefined;
    });
    return draining;
  }

  return {
    isLimited,
    drain,
    stop() {
      stopped = true;
      cancelDrain?.();
      cancelDrain = undefined;
    },
    isBusy: () => inFlight >= MAX_IN_FLIGHT_TELEMETRY,
    async send(header, items, sending = {}) {
      const persist = sending.persist !== false;
      const store = sending.telemetry === true ? options.telemetryStore : options.store;
      const kept: EnvelopeItem[] = [];
      for (const [index, item] of items.entries()) {
        const quantities = entriesOf(quantitiesOf(item));
        if (quantities.some(([category]) => isLimited(category))) {
          for (const [category, quantity] of quantities) {
            if (category !== 'client_report') {
              options.record('ratelimit_backoff', category, quantity);
            }
          }
          if (index === 0 && items[1]?.header.type === 'attachment') return undefined;
        } else {
          kept.push(item);
        }
      }
      if (kept.length === 0) return undefined;
      const quantities: Quantities = {};
      for (const item of kept) {
        for (const [category, quantity] of entriesOf(quantitiesOf(item))) {
          quantities[category] = (quantities[category] ?? 0) + quantity;
        }
      }
      const entry: StoredEnvelope = {
        body: serializeEnvelope(header, kept),
        categories: entriesOf(quantities).map(([category]) => category),
        quantities,
        attempts: 0,
      };
      if (inFlight >= MAX_IN_FLIGHT_ENVELOPES) {
        recordAll('queue_overflow', entry);
        return undefined;
      }
      if (options.isOnline?.() === false) {
        if (persist) await keep(entry, store, true, true);
        else recordAll('network_error', entry);
        return undefined;
      }
      inFlight += 1;
      try {
        const outcome = await attempt(entry);
        if (outcome.kind === 'sent') return outcome.response;
        if (persist) await keep(entry, store, outcome.network, true);
        else recordAll(outcome.network ? 'network_error' : 'send_error', entry);
        return undefined;
      } finally {
        inFlight -= 1;
        options.onRoom();
      }
    },
  };
}
