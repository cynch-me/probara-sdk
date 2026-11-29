import { describe, expect, it } from 'vitest';
import {
  MAX_TEST_AUTOMATION_KEY_LENGTH,
  TEST_CONTEXT_HEADER,
  parseTestContext,
  parseTestContextHeader,
  withTestContext,
} from './test-context.js';
import type { ProbaraEvent } from './types.js';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const KEY = 'e2e/cart.spec.ts > Cart > adds an item';

const event: ProbaraEvent = {
  event_id: 'a'.repeat(32),
  timestamp: 1,
  platform: 'browser',
  level: 'error',
  contexts: { browser: { name: 'Chrome' } },
};

describe('parseTestContext', () => {
  it('reads the run ULID and automation key a reporter set', () => {
    expect(parseTestContext({ runUlid: ULID, automationKey: KEY })).toEqual({
      run_ulid: ULID,
      automation_key: KEY,
    });
  });

  it('ignores a value that is not a run ULID and a key', () => {
    for (const value of [
      undefined,
      null,
      'run',
      { runUlid: 'not-a-ulid', automationKey: KEY },
      { runUlid: ULID.toLowerCase().slice(1), automationKey: KEY },
      { runUlid: ULID, automationKey: '' },
      { runUlid: ULID, automationKey: 7 },
      { runUlid: ULID, automationKey: 'k'.repeat(MAX_TEST_AUTOMATION_KEY_LENGTH + 1) },
    ]) {
      expect(parseTestContext(value)).toBeUndefined();
    }
  });

  it('keeps a key of the longest length the worker accepts', () => {
    const key = 'k'.repeat(MAX_TEST_AUTOMATION_KEY_LENGTH);
    expect(parseTestContext({ runUlid: ULID, automationKey: key })?.automation_key).toBe(key);
  });
});

describe('parseTestContextHeader', () => {
  it('reads the run ULID and the percent-encoded key of the header', () => {
    expect(TEST_CONTEXT_HEADER).toBe('probara-test-context');
    expect(
      parseTestContextHeader(`run_ulid=${ULID};automation_key=${encodeURIComponent(KEY)}`),
    ).toEqual({ run_ulid: ULID, automation_key: KEY });
    expect(
      parseTestContextHeader(` automation_key=${encodeURIComponent(KEY)} ; run_ulid=${ULID} `),
    ).toEqual({ run_ulid: ULID, automation_key: KEY });
  });

  it('ignores a malformed header', () => {
    for (const value of [
      undefined,
      '',
      `run_ulid=${ULID}`,
      `automation_key=${encodeURIComponent(KEY)}`,
      `run_ulid=nope;automation_key=x`,
      `run_ulid=${ULID};automation_key=%E0%A4%A`,
      `run_ulid=${ULID};automation_key=`,
      ['a', 'b'],
    ]) {
      expect(parseTestContextHeader(value)).toBeUndefined();
    }
  });
});

describe('withTestContext', () => {
  it('adds contexts.probara_test to the event, keeping its other contexts', () => {
    expect(withTestContext(event, { runUlid: ULID, automationKey: KEY }).contexts).toEqual({
      browser: { name: 'Chrome' },
      probara_test: { run_ulid: ULID, automation_key: KEY },
    });
  });

  it('leaves the event as it is without a valid test context', () => {
    expect(withTestContext(event, { runUlid: 'x', automationKey: KEY })).toBe(event);
    expect(withTestContext(event, undefined)).toBe(event);
  });
});
