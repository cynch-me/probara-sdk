import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readRunVerdicts, verdictFileOf, writeRunVerdict, type RunVerdict } from './run-verdict.js';

let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'probara-verdict-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const VERDICT: RunVerdict = { client: 'cypress', status: 'excused', exitCodes: [2] };

describe('the verdict a reporter hands to probara run', () => {
  it('is read back, one per run of the command', () => {
    const file = join(dir, 'two');
    expect(verdictFileOf({ PROBARA_RUN_VERDICT_FILE: file })).toBe(file);
    expect(verdictFileOf({ PROBARA_RUN_VERDICT_FILE: ' ' })).toBeUndefined();
    expect(writeRunVerdict(file, VERDICT)).toBe(true);
    expect(writeRunVerdict(file, { ...VERDICT, status: 'blocked' })).toBe(true);
    expect(readRunVerdicts(file)).toEqual([VERDICT, { ...VERDICT, status: 'blocked' }]);
  });

  it('is worth nothing when it is missing, cut short or not a verdict', () => {
    expect(readRunVerdicts(join(dir, 'missing'))).toBeUndefined();
    expect(writeRunVerdict(join(dir, 'no', 'folder'), VERDICT)).toBe(false);
    for (const [name, text] of [
      ['cut', '{"client":"cy'],
      ['other', '{"client":"cypress","status":"excused","exitCodes":["2"]}'],
    ] as const) {
      const file = join(dir, name);
      writeRunVerdict(file, VERDICT);
      appendFileSync(file, text);
      expect(readRunVerdicts(file)).toBeUndefined();
    }
  });
});
