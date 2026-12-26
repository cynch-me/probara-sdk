import { describe, expect, it } from 'vitest';
import { testSelectionOf } from './test-selection.js';

const of = (...args: string[]) => testSelectionOf(['node', '/bin/playwright', ...args]);

describe('testSelectionOf', () => {
  it('reads the options that run what failed or changed', () => {
    expect(of('test', '--last-failed').varying).toBe('--last-failed');
    expect(of('test', '--workers=2', '--only-changed=origin/main').varying).toBe('--only-changed');
  });

  it('reads the filters of a command: by title, or by file', () => {
    expect(of('test', '--grep', '@visual')).toEqual({ varying: undefined, fixed: '--grep' });
    expect(of('test', '-g', 'cart').fixed).toBe('-g');
    expect(of('test', 'tests/visual').fixed).toBe('tests/visual');
  });

  it('takes a shard, a project and any other command for the whole suite', () => {
    for (const args of [
      ['test', '--shard=1/2', '--project', 'chromium'],
      ['merge-reports', '--last-failed'],
      ['test'],
    ]) {
      expect(Object.values(of(...args)).filter((value) => value !== undefined)).toEqual([]);
    }
  });
});
