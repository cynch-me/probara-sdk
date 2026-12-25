import { describe, expect, it } from 'vitest';
import { resolveSnapSettings, snapNonceOf } from './snap-settings.js';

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

describe('snapNonceOf', () => {
  const env = { GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' };

  it('is the nonce that was set, else what the CI gives', () => {
    expect(snapNonceOf('mine', env)).toBe('mine');
    expect(snapNonceOf(undefined, { ...env, PROBARA_SNAP_NONCE: 'nightly-7' })).toBe('nightly-7');
    expect(snapNonceOf(undefined, env)).toBe('4521');
    expect(snapNonceOf(undefined, {})).toBeUndefined();
  });
});
