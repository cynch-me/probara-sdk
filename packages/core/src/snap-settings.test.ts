import { beforeEach, describe, expect, it } from 'vitest';
import {
  resolveSnapSettings,
  resolveSnapSubset,
  snapNonceOf,
  snapUploadSettings,
} from './snap-settings.js';

describe('resolveSnapSettings', () => {
  it('reads the options, else their variables, trimmed', () => {
    expect(
      resolveSnapSettings(
        { snap: true, snapBuildName: ' mobile ', snapNonce: 'nightly-7' },
        { PROBARA_SNAP: 'false', PROBARA_SNAP_BUILD_NAME: 'desktop', PROBARA_SNAP_NONCE: 'other' },
      ),
    ).toEqual({ snap: true, buildName: 'mobile', nonce: 'nightly-7', problems: [] });
    expect(
      resolveSnapSettings(
        {},
        { PROBARA_SNAP: 'true', PROBARA_SNAP_BUILD_NAME: 'desktop', PROBARA_SNAP_NONCE: ' n-8 ' },
      ),
    ).toEqual({ snap: true, buildName: 'desktop', nonce: 'n-8', problems: [] });
    expect(resolveSnapSettings({}, {})).toEqual({ snap: false, problems: [] });
  });

  it('reads the base branch and the pull request of a build', () => {
    const variables = { PROBARA_SNAP_BASE_BRANCH: 'develop', PROBARA_SNAP_PULL_REQUEST: '40' };
    expect(resolveSnapSettings({}, variables)).toEqual({
      snap: false,
      baseBranch: 'develop',
      pullRequest: 40,
      problems: [],
    });
    expect(
      resolveSnapSettings({ snapBaseBranch: ' main ', snapPullRequest: false }, variables),
    ).toEqual({ snap: false, baseBranch: 'main', pullRequest: false, problems: [] });
    expect(resolveSnapSettings({}, { PROBARA_SNAP_PULL_REQUEST: 'false' }).pullRequest).toBe(false);
    expect(resolveSnapSettings({ snapBaseBranch: 7, snapPullRequest: 'x' }, {}).problems).toEqual([
      'snapBaseBranch must be a string',
      'snapPullRequest must be the number of a pull request, or false for none',
    ]);
  });

  it('reads what the build is, and hands it to the upload', () => {
    const settings = resolveSnapSettings(
      { snap: true, snapMode: 'monitoring', snapSkipped: false, snapReferenceBranch: 'release' },
      { PROBARA_SNAP_SUBSET: 'true', PROBARA_SNAP_MODE: 'ci', PROBARA_SNAP_BUILD_NAME: 'ui' },
    );
    expect(settings.problems).toEqual([]);
    expect(snapUploadSettings(settings)).toEqual({
      buildName: 'ui',
      mode: 'monitoring',
      subset: true,
      skipped: false,
      referenceBranch: 'release',
    });
    expect(resolveSnapSettings({ snapReferenceCommit: 'abc' }, {}).problems).toEqual([
      'snapReferenceCommit must be a full 40-character SHA',
    ]);
  });

  it('names the options of a wrong type', () => {
    expect(
      resolveSnapSettings({ snap: 'yes', snapBuildName: 7, snapNonce: 8 }, {}).problems,
    ).toEqual([
      'snap must be true or false',
      'snapBuildName must be a string',
      'snapNonce must be a string',
    ]);
  });
});

describe('resolveSnapSubset', () => {
  const lines: string[] = [];
  const say = (line: string) => void lines.push(line);
  const logger = { debug: say, info: say, warn: say, error: say };
  beforeEach(() => {
    lines.length = 0;
  });

  it('is what was set, whatever the command of the run says', () => {
    expect(resolveSnapSubset(false, { varying: '--last-failed' }, logger)).toBe(false);
    expect(resolveSnapSubset(true, {}, logger)).toBe(true);
    expect(lines).toEqual([]);
  });

  it('is a run that picks its tests by what changed or failed', () => {
    expect(resolveSnapSubset(undefined, { varying: '--last-failed' }, logger)).toBe(true);
    expect(lines).toEqual([expect.stringContaining('--last-failed ran a part of the tests')]);
  });

  it('only says what to set for a filter a command may always have', () => {
    expect(resolveSnapSubset(undefined, { fixed: '--grep' }, logger)).toBeUndefined();
    expect(lines).toEqual([expect.stringContaining('set snapSubset: true')]);
    expect(resolveSnapSubset(undefined, {}, logger)).toBeUndefined();
    expect(lines).toHaveLength(1);
  });
});

describe('snapNonceOf', () => {
  const env = { GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' };

  it('is the nonce that was set, else what the CI gives', () => {
    expect(snapNonceOf('mine', env)).toBe('mine');
    expect(snapNonceOf(undefined, { ...env, PROBARA_SNAP_NONCE: 'nightly-7' })).toBe('nightly-7');
    expect(snapNonceOf(undefined, env)).toBe('4521');
    expect(snapNonceOf(undefined, {})).toBeUndefined();
  });
});
