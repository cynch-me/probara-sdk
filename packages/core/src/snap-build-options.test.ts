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

  it('reads how the build is compared: a preset, or detectors as an object or as JSON', () => {
    const detectors = { detectors: [{ colorThreshold: 0.1, minDiffArea: '20px' }] };
    const diffOf = (option: unknown, variable?: string) =>
      resolveSnapBuildOptions({ diff: option }, { PROBARA_SNAP_DIFF: variable }, named);

    expect(diffOf(undefined, 'tolerant')).toEqual({ diff: 'tolerant', problems: [] });
    expect(diffOf(detectors, 'tolerant')).toEqual({ diff: detectors, problems: [] });
    expect(diffOf(undefined, JSON.stringify(detectors)).diff).toEqual(detectors);
    expect(diffOf(' strict ').diff).toBe('strict');
    for (const wrong of [0.2, 'loose', '{"detectors":[]}', '{']) {
      expect(diffOf(wrong).problems).toEqual([
        'snapDiff must be strict, sensitive, standard, tolerant, relaxed or detectors, such as {"detectors":[{"colorThreshold":0.1,"minDiffArea":"20px"}]}',
      ]);
    }
    expect(diffOf(undefined, 'loose').problems[0]).toMatch(/^PROBARA_SNAP_DIFF must be/);
  });

  it('reads whether a build without screenshots is sent', () => {
    expect(resolveSnapBuildOptions({}, { PROBARA_SNAP_ALLOW_EMPTY: 'true' })).toEqual({
      allowEmpty: true,
      problems: [],
    });
    expect(resolveSnapBuildOptions({ allowEmpty: 'x' }, {}, named).problems).toEqual([
      'snapAllowEmpty must be true or false',
    ]);
  });

  it('sets nothing that nobody set, and takes a blank variable as unset', () => {
    expect(resolveSnapBuildOptions({}, { PROBARA_SNAP_SUBSET: '' })).toEqual({ problems: [] });
  });

  it('takes a reference commit of a SHA-1 or a SHA-256 repository', () => {
    for (const length of [40, 64]) {
      const referenceCommit = 'A'.repeat(length);
      expect(resolveSnapBuildOptions({ referenceCommit }, {})).toMatchObject({
        problems: [],
        referenceCommit: referenceCommit.toLowerCase(),
      });
    }
    expect(resolveSnapBuildOptions({ referenceCommit: 'a'.repeat(50) }, {}).problems).toHaveLength(
      1,
    );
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
      'referenceCommit must be a full commit SHA',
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
