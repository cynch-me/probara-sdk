import { describe, expect, it } from 'vitest';
import { snapDefaultsOf, withSnapDefaults } from './snap-defaults.js';
import { resolveSnapDefaults } from './snap-settings.js';

describe('withSnapDefaults', () => {
  it('fills what a capture leaves out, a step of the stabilization too', () => {
    const defaults = { hide: ['.clock'], css: 'a {}', stabilize: { hideCarets: false } };

    expect(
      withSnapDefaults(
        { css: 'b {}', hide: undefined, stabilize: { waitForFonts: false } },
        defaults,
      ),
    ).toEqual({
      hide: ['.clock'],
      css: 'b {}',
      stabilize: { hideCarets: false, waitForFonts: false },
    });
    expect(withSnapDefaults({ stabilize: false }, defaults).stabilize).toBe(false);
  });

  it('leaves the quality of the default type out of a capture of another type', () => {
    expect(withSnapDefaults({ type: 'png' }, { type: 'jpeg', quality: 60 })).toEqual({
      type: 'png',
    });
  });
});

describe('snapDefaultsOf', () => {
  it('keeps for an ARIA snapshot only what it takes', () => {
    const defaults = { hide: ['.clock'], viewports: ['iphone-x' as const], type: 'jpeg' as const };

    expect(snapDefaultsOf(defaults, 'aria')).toEqual({ hide: ['.clock'] });
    expect(snapDefaultsOf(defaults, 'image')).toEqual(defaults);
  });
});

describe('resolveSnapDefaults', () => {
  it('takes the option over the variable, which is JSON', () => {
    const env = { PROBARA_SNAP_DEFAULTS: '{"mask":[".avatar"],"fullPage":true}' };

    expect(resolveSnapDefaults(undefined, env)).toEqual({
      value: { mask: ['.avatar'], fullPage: true },
    });
    expect(resolveSnapDefaults({ hide: ['.clock'] }, env)).toEqual({ value: { hide: ['.clock'] } });
    expect(resolveSnapDefaults(undefined, {})).toEqual({});
  });

  it.each([
    [{ hide: '.clock' }, 'snapDefaults: hide must be a list of CSS selectors'],
    [{ colour: 'red' }, 'snapDefaults: "colour" is no capture option of a whole run'],
    [{ viewports: ['toaster'] }, 'snapDefaults: "toaster" is no viewport preset'],
    [{ animations: 'slow' }, 'snapDefaults: animations must be disabled or allow'],
    [{ fullPage: 'yes' }, 'snapDefaults: fullPage must be a boolean'],
    [['.clock'], 'snapDefaults must be an object of capture options'],
  ])('refuses %j', (given, problem) => {
    expect(resolveSnapDefaults(given, {}).problem).toBe(problem);
  });

  it('names the variable, and never its value, when it is no JSON', () => {
    expect(resolveSnapDefaults(undefined, { PROBARA_SNAP_DEFAULTS: '{hide' }).problem).toBe(
      'PROBARA_SNAP_DEFAULTS must be an object of capture options, as JSON',
    );
  });
});
