import { beforeEach, describe, expect, it } from 'vitest';
import {
  resolveSnapSettings,
  resolveSnapSubset,
  snapNonceOf,
  snapSetupOf,
  snapUploadSettings,
  splitSnapOptions,
  warnUnsentSnapSubset,
  type SnapSettingsInput,
  type SnapTestSelection,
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
      'snapReferenceCommit must be a full commit SHA',
    ]);
  });

  it('reads where the screenshots are saved, how they are compared, and whether an empty build is sent', () => {
    const settings = resolveSnapSettings(
      { snapDiff: 'strict', snapAllowEmpty: true },
      { PROBARA_SNAP_OUTPUT: ' .probara-snap ', PROBARA_SNAP_DIFF: 'relaxed' },
    );
    expect(snapUploadSettings(settings)).toEqual({
      output: '.probara-snap',
      diff: 'strict',
      allowEmpty: true,
    });
    expect(resolveSnapSettings({ snapOutput: 'a' }, { PROBARA_SNAP_OUTPUT: 'b' }).output).toBe('a');
    expect(resolveSnapSettings({ snapOutput: 7, snapDiff: 'loose' }, {}).problems).toEqual([
      'snapOutput must be a string',
      expect.stringMatching(/^snapDiff must be strict, /),
    ]);
  });

  it('reads whether a failed upload fails the run, which then needs a connection', () => {
    const chosen = resolveSnapSettings({}, { PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE: 'true' });
    expect(chosen.failOnUploadFailure).toBe(true);
    expect(snapUploadSettings(chosen)).toEqual({ required: true });
    expect(
      snapUploadSettings(
        resolveSnapSettings(
          { snapFailOnUploadFailure: false },
          { PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE: 'true' },
        ),
      ),
    ).toEqual({});
    expect(resolveSnapSettings({ snapFailOnUploadFailure: 'x' }, {}).problems).toEqual([
      'snapFailOnUploadFailure must be true or false',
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

describe('snapSetupOf', () => {
  const setupOf = (options: SnapSettingsInput) => snapSetupOf(resolveSnapSettings(options, {}));

  it('takes part in a run that saves its screenshots, and offline when it saves them or must fail', () => {
    expect(setupOf({})).toEqual({
      snap: false,
      snapOffline: false,
      snapRequired: false,
      snapProblems: [],
    });
    expect(setupOf({ snapOutput: 'saved' })).toMatchObject({ snap: true, snapOffline: true });
    expect(setupOf({ snapFailOnUploadFailure: true, snapMode: 'x' })).toEqual({
      snap: true,
      snapOffline: true,
      snapRequired: true,
      snapProblems: ['snapMode must be ci or monitoring'],
    });
    expect(setupOf({ snapFailOnUploadFailure: true, snap: false })).toMatchObject({
      snap: false,
      snapRequired: false,
    });
  });
});

describe('splitSnapOptions', () => {
  it('tells the Snap options from the others', () => {
    expect(splitSnapOptions({ snapMode: 'ci', snap: true, debug: true, snapshots: 1 })).toEqual({
      snap: { snapMode: 'ci', snap: true },
      rest: { debug: true, snapshots: 1 },
    });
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

describe('warnUnsentSnapSubset', () => {
  const said = (
    settings: Parameters<typeof warnUnsentSnapSubset>[0],
    selection: SnapTestSelection = {},
  ) => {
    const lines: string[] = [];
    const say = (line: string) => void lines.push(line);
    const logger = { debug: say, info: say, warn: say, error: say };
    warnUnsentSnapSubset(settings, selection, { remedy: 'set snap: true' }, logger);
    return lines;
  };

  it('says that a part of the tests without screenshots sent no build, and what sends it', () => {
    const line = expect.stringMatching(/no Snap build.*required check.*set snap: true/) as unknown;
    expect(said({ subset: true })).toEqual([line]);
    expect(said({ buildName: 'mobile' }, { varying: '--changed' })).toEqual([line]);
  });

  it('says nothing of a whole run, nor of one no option says has visual tests', () => {
    expect(said({}, { varying: '--changed' })).toEqual([]);
    expect(said({ defaults: undefined }, { varying: '--changed' })).toEqual([]);
    expect(said({ subset: false }, { varying: '--changed' })).toEqual([]);
    expect(said({ buildName: 'mobile' }, { fixed: '--grep' })).toEqual([]);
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
