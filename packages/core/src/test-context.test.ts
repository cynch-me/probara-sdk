import { describe, expect, it } from 'vitest';
import { TEST_CONTEXT_GLOBAL, TEST_CONTEXT_HEADER, testContextHeader } from './test-context.js';

describe('testContextHeader', () => {
  it('names the run and percent-encodes the key, which may hold any character', () => {
    expect(TEST_CONTEXT_HEADER).toBe('probara-test-context');
    expect(TEST_CONTEXT_GLOBAL).toBe('__PROBARA_TEST_CONTEXT__');
    expect(
      testContextHeader({
        runUlid: '01J9Z3K4M5N6P7Q8R9S0T1V2W3',
        automationKey: 'cart.spec.ts > Cart > pays; 100% = ñ',
      }),
    ).toBe(
      'run_ulid=01J9Z3K4M5N6P7Q8R9S0T1V2W3;automation_key=cart.spec.ts%20%3E%20Cart%20%3E%20pays%3B%20100%25%20%3D%20%C3%B1',
    );
  });
});
