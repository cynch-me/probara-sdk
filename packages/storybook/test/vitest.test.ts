import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VERSION } from '../src/version.js';
import {
  ariaOf,
  EXPECTED,
  failuresOf,
  screenshotOf,
  screenshotsOf,
  sizeOf,
} from './support/screenshots.js';
import {
  COMMIT,
  createWorkspace,
  installOf,
  probaraEnv,
  TOKEN,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const TIMEOUT = 300_000;
const VITEST = join(installOf('vitest'), 'vitest.mjs');

describe('the stories of a Storybook, run by its Vitest addon', () => {
  let fake: FakeProbara;
  let workspace: Workspace;
  let run: CommandRun;

  beforeAll(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    workspace = await createWorkspace('stories');
    run = await workspace.node([VITEST, 'run'], probaraEnv(fake));
  }, TIMEOUT);

  afterAll(async () => {
    await fake.close();
    await workspace.remove();
  });

  const named = (name: string) => screenshotOf(fake, name);
  const size = (name: string) => sizeOf(fake, name);

  it('captures each story and each mode once, in one build', () => {
    expect(
      screenshotsOf(fake)
        .map(({ name }) => name)
        .sort(),
      run.output,
    ).toEqual(EXPECTED);
    expect(fake.snapBuilds()).toMatchObject([{ commit: COMMIT, branch: 'feat/button' }]);
    expect(run.output).not.toContain(TOKEN);
  });

  it('keeps the results of the stories: only the broken one fails', () => {
    expect(run.exitCode).toBe(1);
    expect(run.output).toContain('the play function failed');
    expect(run.output).toMatch(/Tests\s+1 failed \| 17 passed/);
  });

  it('sends the page of the broken story as the failure of its test', () => {
    expect(failuresOf(fake)).toMatchObject([
      {
        name: 'button--broken (failed)',
        story: { id: 'button--broken', name: 'Broken' },
        sdk: { name: '@probara/storybook', version: VERSION },
        test: { automationKey: 'stories/button.stories.js > Broken' },
      },
    ]);
  });

  it('fits a story to its content, with its padding and its zoom, however wide it is', () => {
    expect(size('primary')).toEqual([(100 + 20 + 32) * 2, (20 + 20 + 32) * 2]);
    expect(size('wide')).toEqual([(1500 + 20 + 32) * 2, (30 + 20 + 32) * 2]);
  });

  it('captures the whole page of a story that is not fitted', () => {
    const [width, height] = size('whole');
    expect(width).toBe(1200);
    expect(height).toBeGreaterThanOrEqual(1420);
  });

  it('renders each mode with its globals, its viewport and its options', () => {
    expect(named('themes [dark]')?.sha256).not.toBe(named('themes [light]')?.sha256);
    expect(named('themes [light]')?.sha256).toBe(named('primary')?.sha256);
    expect(named('themes [light]')).toMatchObject({ diff: 'strict' });
    expect(named('themes [dark]')).toMatchObject({ diff: 'relaxed' });
    expect(named('phone [phone]')?.viewport).toEqual({ width: 390, height: 844 });
    expect(named('phone [turned]')?.viewport).toEqual({ width: 844, height: 390 });
    expect(size('phone [phone]')[0]).toBe(390);
    expect(size('phone [turned]')[0]).toBe(844);
  });

  it('sets the color scheme of a mode, and gives it back', () => {
    expect(named('media [day]')?.colorMode).toBe('light');
    expect(named('media [night]')?.colorMode).toBe('dark');
    expect(named('media [day]')?.sha256).not.toBe(named('media [night]')?.sha256);
    expect(named('hooks')?.colorMode).toBe('light');
  });

  it('captures a story after its play function, and in the middle of it on demand', () => {
    expect(size('clicked')).toEqual([(200 + 20 + 32) * 2, (20 + 20 + 32) * 2]);
    expect(size('clicked/open')).toEqual([220, 40]);
    expect(size('clicked-in-modes/open [dark]')).toEqual([220, 40]);
  });

  it('looks for an element in the story, then outside of it, and refuses one nobody sees', () => {
    expect(size('element/button')).toEqual([108, 28]);
    expect(size('element/portal')).toEqual([60, 30]);
    expect(size('portal')).toEqual([(200 + 60) * 2 + 16, (100 + 30) * 2 + 16]);
    expect(run.output).not.toContain('was refused with');
  });

  it('calls the hooks in the page, and tells the story that it is captured', () => {
    expect(size('hooks')).toEqual([200, 40]);
    expect(size('captured')).toEqual([150, 40]);
  });

  it('sends the ARIA snapshot with its screenshot, and the story of each one', () => {
    const [aria, ...others] = ariaOf(fake);
    expect(others).toEqual([]);
    expect(aria).toMatchObject({ parentName: aria?.name });
    expect(screenshotOf(fake, 'themes [dark]')?.story).toMatchObject({
      id: 'button--themes',
      mode: 'dark',
    });
    expect(screenshotsOf(fake).filter(({ story }) => story === undefined)).toEqual([]);
  });

  it('says which package took the screenshots, and of which test', () => {
    expect(named('primary')).toMatchObject({
      browserVersion: expect.stringMatching(/^\d+\./) as string,
      sdk: { name: '@probara/storybook', version: VERSION },
      test: { automationKey: 'stories/button.stories.js > Primary' },
    });
  });
});
