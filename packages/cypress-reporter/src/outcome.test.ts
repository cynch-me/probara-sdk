import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRunVerdicts, type TestResultInput } from '@probara/core';
import { describe, expect, it } from 'vitest';
import {
  addSpec,
  decidingResult,
  exitCodesOf,
  handOver,
  newTally,
  runOutcomeOf,
} from './outcome.js';

const SPEC = 'cypress/e2e/cart.cy.js';
const WRAPPED = { PROBARA_RUN_VERDICT_FILE: '/tmp/verdict' };

function result(title: string, status: TestResultInput['status'] = 'failed'): TestResultInput {
  return { identity: { file: SPEC, titlePath: [title] }, status };
}

describe('the attempt that decides on a test', () => {
  const [passed, failed] = [result('Cart', 'passed'), result('Cart', 'failed')];
  const repeat = 'new_test' as const;

  it('is the last one, as for Cypress', () => {
    expect(decidingResult([failed, passed], false)?.status).toBe('passed');
    expect(decidingResult([passed, failed], false)?.status).toBe('failed');
  });

  it('is any that passed when a new test was repeated, or any that failed with failOnFlaky', () => {
    const attempts = [
      { ...failed, repeat },
      { ...passed, repeat },
      { ...failed, repeat },
    ];
    expect(decidingResult(attempts, false)?.status).toBe('passed');
    expect(decidingResult(attempts, true)?.status).toBe('failed');
    expect(decidingResult([{ ...passed, repeat }], true)?.status).toBe('passed');
  });
});

describe('what failed in a cypress run', () => {
  it('names the tests whose last attempt failed, and the code Cypress ends with', () => {
    const tally = newTally();
    const failed = result('Cart adds');
    addSpec(tally, SPEC, [failed, result('Cart pays', 'passed')], { failures: 1, skipped: 0 });
    expect(runOutcomeOf(tally, { totalFailed: 1 }, WRAPPED)).toEqual({
      failures: [failed],
      otherFailures: [],
      originalExitCode: 1,
    });
  });

  it('says the exit code is Cypress’s when probara run did not start it', () => {
    const tally = newTally();
    addSpec(tally, SPEC, [result('Cart adds')], { failures: 1 });
    expect(runOutcomeOf(tally, { totalFailed: 1 }, {})?.exitCodeFixed).toContain(
      'probara run -- cypress run',
    );
  });

  it('counts a suite hook, the tests it left out and a failure no result explains apart', () => {
    const tally = newTally();
    addSpec(tally, SPEC, [result('Cart "before all" hook for "adds"')], {
      failures: 1,
      skipped: 2,
    });
    addSpec(tally, 'other.cy.js', [], { failures: 1 });
    expect(runOutcomeOf(tally, { totalFailed: 2 }, WRAPPED)).toMatchObject({
      failures: [],
      otherFailures: [
        `A hook of ${SPEC} failed: Cart "before all" hook for "adds"`,
        `${SPEC}: a failing hook left 2 tests without running`,
        'other.cy.js: Cypress counts 1 failed test, and 0 reported',
      ],
    });
  });

  it('counts a Cypress that could not run', () => {
    expect(
      runOutcomeOf(newTally(), { status: 'failed', message: 'no browser' }, WRAPPED),
    ).toMatchObject({ otherFailures: ['Cypress could not run: no browser'], originalExitCode: 1 });
  });

  it('passes for a run in which nothing failed', () => {
    expect(runOutcomeOf(newTally(), { totalFailed: 0 }, WRAPPED)).toMatchObject({
      failures: [],
      originalExitCode: 0,
    });
  });

  it('knows the exit codes of --posix-exit-codes, from the command or the package script', () => {
    expect(exitCodesOf(3, {})).toEqual([3]);
    expect(exitCodesOf(300, {})).toEqual([300, 44]);
    expect(exitCodesOf(3, { npm_lifecycle_script: 'cypress run --posix-exit-codes' })).toEqual([1]);
    expect(exitCodesOf(3, { PROBARA_RUN_COMMAND: 'cypress run --posix-exit-codes' })).toEqual([1]);
  });

  it('hands the decision to probara run with those codes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'probara-cypress-verdict-'));
    const file = join(dir, 'verdict');
    const summary = {
      status: 'excused' as const,
      quarantined: [],
      blocking: [],
      flakyNewTests: [],
      otherFailures: [],
      originalExitCode: 2,
      exitCode: 0,
    };
    expect(handOver(summary, { totalFailed: 2 }, { PROBARA_RUN_VERDICT_FILE: file })).toBe(true);
    expect(readRunVerdicts(file)).toEqual([
      { client: 'probara-cypress-reporter', status: 'excused', exitCodes: [2] },
    ]);
    rmSync(dir, { recursive: true, force: true });
  });
});
