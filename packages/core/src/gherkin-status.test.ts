import { describe, expect, it } from 'vitest';
import {
  cucumberStepStatus,
  nativeScenarioStatus,
  ownStatusOfTags,
  scenarioStatus,
} from './gherkin-status.js';

describe('cucumberStepStatus', () => {
  it('maps a passed step to passed, in the JSON and the Cucumber Messages spelling', () => {
    expect(cucumberStepStatus('passed')).toBe('passed');
    expect(cucumberStepStatus('PASSED')).toBe('passed');
  });

  it('maps a failed or an ambiguous step to failed, in both spellings', () => {
    for (const status of ['failed', 'FAILED', 'ambiguous', 'AMBIGUOUS']) {
      expect(cucumberStepStatus(status)).toBe('failed');
    }
  });

  it('maps a step that did not run to skipped: skipped, pending, undefined and unknown', () => {
    for (const status of [
      'skipped',
      'pending',
      'undefined',
      'unknown',
      'SKIPPED',
      'PENDING',
      'UNDEFINED',
      'UNKNOWN',
    ]) {
      expect(cucumberStepStatus(status)).toBe('skipped');
    }
  });

  it('maps a missing or unrecognized status to skipped', () => {
    for (const status of [undefined, null, 42, '', 'broken']) {
      expect(cucumberStepStatus(status)).toBe('skipped');
    }
  });
});

describe('scenarioStatus', () => {
  it('passes a scenario whose steps all passed, and a scenario with no steps', () => {
    expect(scenarioStatus(['passed', 'passed'])).toBe('passed');
    expect(scenarioStatus([])).toBe('passed');
  });

  it('is skipped when a step did not run, and failed when a step failed', () => {
    expect(scenarioStatus(['passed', 'skipped'])).toBe('skipped');
    expect(scenarioStatus(['passed', 'failed'])).toBe('failed');
  });

  it('is failed whenever any step failed, whatever the other steps did', () => {
    expect(scenarioStatus(['skipped', 'failed', 'passed'])).toBe('failed');
    expect(scenarioStatus(['failed', 'skipped'])).toBe('failed');
  });
});

describe('nativeScenarioStatus', () => {
  it('is the status Cucumber gives the scenario: the worst of those that decided it, in lowercase', () => {
    expect(nativeScenarioStatus(['PASSED', 'UNDEFINED', 'SKIPPED'])).toBe('undefined');
    expect(nativeScenarioStatus(['passed', 'pending', 'skipped'])).toBe('pending');
    expect(nativeScenarioStatus(['PENDING', 'UNDEFINED'])).toBe('undefined');
    expect(nativeScenarioStatus(['SKIPPED', 'AMBIGUOUS', 'FAILED'])).toBe('failed');
    expect(nativeScenarioStatus(['PASSED', 'UNKNOWN'])).toBe('unknown');
  });

  it('is undefined for a scenario with no status to tell', () => {
    expect(nativeScenarioStatus([])).toBeUndefined();
    expect(nativeScenarioStatus([undefined])).toBeUndefined();
  });
});

describe('ownStatusOfTags', () => {
  it('reads the last @probara_status tag, with or without its @', () => {
    expect(
      ownStatusOfTags(['@smoke', '@probara_status:flaky', 'probara_status:known_issue']),
    ).toEqual({ ownStatus: 'known_issue', problems: [] });
    expect(ownStatusOfTags(['@smoke', '@probara:SHOP-1'])).toEqual({ problems: [] });
  });
});
