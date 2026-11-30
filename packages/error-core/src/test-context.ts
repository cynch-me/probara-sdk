/**
 * The test a Probara reporter (Playwright, Cypress) says is running against the app: the run it
 * reports into and the automation key of the test, attached to events as `contexts.probara_test`.
 */
import type { ProbaraEvent } from './types.js';

/** The longest automation key Probara stores for a test case, as the reporters build it. */
export const MAX_TEST_AUTOMATION_KEY_LENGTH = 1024;

/** The request header the reporters add and `@probara/node` reads. */
export const TEST_CONTEXT_HEADER = 'probara-test-context';

/** `contexts.probara_test` of an event. */
export interface TestContext {
  run_ulid: string;
  automation_key: string;
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function contextOf(runUlid: unknown, automationKey: unknown): TestContext | undefined {
  if (typeof runUlid !== 'string' || !ULID.test(runUlid)) return undefined;
  if (
    typeof automationKey !== 'string' ||
    automationKey === '' ||
    automationKey.length > MAX_TEST_AUTOMATION_KEY_LENGTH
  )
    return undefined;
  return { run_ulid: runUlid, automation_key: automationKey };
}

/** `globalThis.__PROBARA_TEST_CONTEXT__` (`{ runUlid, automationKey }`), or `undefined` unless valid. */
export function parseTestContext(value: unknown): TestContext | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { runUlid, automationKey } = value as Record<string, unknown>;
  return contextOf(runUlid, automationKey);
}

function decoded(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/**
 * The header `run_ulid=<ULID>;automation_key=<percent-encoded key>`, or `undefined` unless valid.
 */
export function parseTestContextHeader(value: unknown): TestContext | undefined {
  if (typeof value !== 'string') return undefined;
  const fields = new Map<string, string>();
  for (const part of value.split(';')) {
    const at = part.indexOf('=');
    if (at === -1) continue;
    fields.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return contextOf(fields.get('run_ulid'), decoded(fields.get('automation_key')));
}

/** `event` with `contexts.probara_test` from `value` (as {@link parseTestContext} reads it). */
export function withTestContext(event: ProbaraEvent, value: unknown): ProbaraEvent {
  const context = parseTestContext(value);
  if (context === undefined) return event;
  return { ...event, contexts: { ...event.contexts, probara_test: { ...context } } };
}
