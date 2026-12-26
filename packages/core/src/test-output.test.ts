import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detailsOf } from './channel-details.js';
import { toReportEntry } from './result.js';
import { endOfOutput, endOfOutputFiles } from './test-output.js';

const LIMIT = 16_000;

describe('endOfOutput', () => {
  it('joins the streams as plain text, and says nothing for a blank output', () => {
    expect(endOfOutput(['\u001B[31mred\u001B[0m\r\n', '', 'careful\n'])).toBe('red\ncareful');
    expect(endOfOutput(['', ' \n'])).toBeUndefined();
    expect(endOfOutput([])).toBeUndefined();
  });

  it('keeps the end, at a whole character', () => {
    const output = endOfOutput([`start${'x'.repeat(100_000)}end`]);
    expect(output).toHaveLength(LIMIT);
    expect(output?.endsWith('xend')).toBe(true);
    expect(endOfOutput([`${'😀'.repeat(LIMIT)}!`])).toBe(`${'😀'.repeat(LIMIT / 2 - 1)}!`);
  });
});

describe('endOfOutputFiles', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'probara-output-'));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the end of each stream an adapter captured, and skips a file that is gone', () => {
    const [stdout, stderr] = [join(dir, 'out'), join(dir, 'err')];
    writeFileSync(stdout, 'hello\n');
    writeFileSync(stderr, `start${'é'.repeat(100_000)}end`);
    expect(endOfOutputFiles([stdout, join(dir, 'gone')])).toBe('hello');
    const output = endOfOutputFiles([stdout, stderr]);
    expect(output).toHaveLength(LIMIT);
    expect(output?.endsWith('éend')).toBe(true);
    expect(output).not.toContain('\uFFFD');
  });

  it('gets them from the lines of the attempt, apart from the files a test attached', () => {
    const line = { type: 'attachment' as const, file: 'a.test.ts', test: 'adds', attempt: 1 };
    const captured = '3f1c2d4e-0000-4000-8000-000000000001';
    const details = detailsOf(
      [
        { ...line, name: 'stdout.log', copy: '3f1c2d4e-0000-4000-8000-000000000002' },
        { ...line, name: 'stdout.log', copy: captured, output: true },
      ],
      dir,
    );
    expect(details.attachments).toHaveLength(2);
    expect(details.outputFiles).toEqual([join(dir, 'files', captured)]);
  });
});

describe('the output of a result', () => {
  it('is sent for a failed or blocked one only', () => {
    const outputOf = (status: 'passed' | 'failed' | 'blocked' | 'skipped') =>
      toReportEntry({ identity: { titlePath: ['adds'] }, status, output: 'hello\n' }).entry.output;
    expect(outputOf('failed')).toBe('hello');
    expect(outputOf('blocked')).toBe('hello');
    expect(outputOf('passed')).toBeUndefined();
    expect(outputOf('skipped')).toBeUndefined();
  });
});
