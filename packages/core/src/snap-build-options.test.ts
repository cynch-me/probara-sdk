import { describe, expect, it } from 'vitest';
import { resolveSnapBuildOptions } from './snap-build-options.js';

const COMMIT = 'A'.repeat(40);

const named = (name: string) => `snap${name.charAt(0).toUpperCase()}${name.slice(1)}`;

describe('resolveSnapBuildOptions', () => {
  it('reads each option, else its variable', () => {
    const variables = {
      PROBARA_SNAP_MODE: 'monitoring',
      PROBARA_SNAP_SUBSET: 'true',
      PROBARA_SNAP_SKIPPED: '1',
      PROBARA_SNAP_REFERENCE_BRANCH: ' release ',
      PROBARA_SNAP_REFERENCE_COMMIT: COMMIT,
      PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS: '12, 13,12',
    };
    expect(resolveSnapBuildOptions({}, variables)).toEqual({
      mode: 'monitoring',
      subset: true,
      skipped: true,
      referenceBranch: 'release',
      referenceCommit: COMMIT.toLowerCase(),
      mergeQueuePullRequests: [12, 13],
      problems: [],
    });
    expect(
      resolveSnapBuildOptions(
        {
          mode: 'ci',
          subset: false,
          skipped: false,
          referenceBranch: 'develop',
          referenceCommit: 'b'.repeat(40),
          mergeQueuePullRequests: [7],
        },
        variables,
      ),
    ).toEqual({
      mode: 'ci',
      subset: false,
      skipped: false,
      referenceBranch: 'develop',
      referenceCommit: 'b'.repeat(40),
      mergeQueuePullRequests: [7],
      problems: [],
    });
  });

  it('sets nothing that nobody set, and takes a blank variable as unset', () => {
    expect(resolveSnapBuildOptions({}, { PROBARA_SNAP_SUBSET: '' })).toEqual({ problems: [] });
  });

  it('names every value that cannot be used, by its option or its variable', () => {
    expect(
      resolveSnapBuildOptions(
        { mode: 'nightly', subset: 'yes', referenceCommit: 'abc1234' },
        { PROBARA_SNAP_SKIPPED: 'maybe', PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS: '12,main' },
      ).problems,
    ).toEqual([
      'mode must be ci or monitoring',
      'subset must be true or false',
      expect.stringContaining('PROBARA_SNAP_SKIPPED'),
      'referenceCommit must be a full 40-character SHA',
      'PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS must be the numbers of pull requests, separated by commas',
    ]);
    expect(resolveSnapBuildOptions({}, { PROBARA_SNAP_MODE: 'x' }, named).problems).toEqual([
      'PROBARA_SNAP_MODE must be ci or monitoring',
    ]);
    expect(resolveSnapBuildOptions({ mode: 'x' }, {}, named).problems).toEqual([
      'snapMode must be ci or monitoring',
    ]);
  });
});
