import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VERSION } from '../src/version.js';
import { screenshotsOf } from './support/screenshots.js';
import {
  createWorkspace,
  installOf,
  probaraEnv,
  TOKEN,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

describe('the stories a test of Vitest composes itself', () => {
  let fake: FakeProbara;
  let workspace: Workspace;
  let run: CommandRun;

  beforeAll(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    workspace = await createWorkspace('portable');
    run = await workspace.node([join(installOf('vitest'), 'vitest.mjs'), 'run'], probaraEnv(fake));
  }, 300_000);

  afterAll(async () => {
    await fake.close();
    await workspace.remove();
  });

  const named = (name: string) => screenshotsOf(fake).find((each) => each.name === name);

  it('are named and rendered in their modes as the plugin does', () => {
    expect(run.exitCode, run.output).toBe(0);
    expect(
      screenshotsOf(fake)
        .map(({ name }) => name)
        .sort(),
      run.output,
    ).toEqual([
      'menu--in-themes [dark]',
      'menu--in-themes [light]',
      'menu--open-menu',
      'menu--open-menu/closed',
      'menu--primary',
    ]);
    expect(named('menu--in-themes [light]')?.sha256).toBe(named('menu--primary')?.sha256);
    expect(named('menu--in-themes [dark]')?.sha256).not.toBe(named('menu--primary')?.sha256);
    expect(named('menu--open-menu')?.sha256).not.toBe(named('menu--open-menu/closed')?.sha256);
  });

  it('keep their id, title, name and tags, and the test that took them', () => {
    expect(named('menu--primary')).toMatchObject({
      diff: 'strict',
      story: { id: 'menu--primary', title: 'Menu', name: 'Primary', play: false },
      sdk: { name: '@probara/storybook', version: VERSION },
      test: { automationKey: 'src/menu.test.js > shows the menu', file: 'src/menu.test.js' },
    });
    expect(named('menu--primary')?.story?.tags).toContain('ui');
    expect(named('menu--in-themes [dark]')?.story).toMatchObject({ mode: 'dark' });
    expect(named('menu--open-menu')?.story).toMatchObject({ name: 'Open Menu', play: true });
  });
});
