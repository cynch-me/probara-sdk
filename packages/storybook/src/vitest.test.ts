import ProbaraVitestReporter from '@probara/vitest-reporter';
import { describe, expect, it } from 'vitest';
import type { Plugin } from 'vitest/config';
import { probaraStorybook, type ProbaraStorybookOptions } from './vitest.js';

const STORYBOOK = { name: 'vite-plugin-storybook-test' };

function configure(
  options: ProbaraStorybookOptions = {},
  { reporters = ['default'] as unknown[], watch = false, plugins = [STORYBOOK] as object[] } = {},
) {
  const provided: Record<string, unknown> = {};
  const warnings: string[] = [];
  const setupFiles = ['storybook.js', 'mine.js'];
  const config = { reporters, watch };
  const hook = probaraStorybook(options).configureVitest as (context: object) => void;
  hook({
    vitest: { config, logger: { warn: (message: string) => warnings.push(message) } },
    project: {
      name: 'storybook',
      config: { setupFiles },
      vite: { config: { plugins } },
      provide: (key: string, value: unknown) => {
        provided[key] = value;
      },
    },
  });
  return {
    reporters,
    provided,
    warnings,
    setupFiles: setupFiles.map((file) => file.split('/').at(-1)),
  };
}

describe('probaraStorybook', () => {
  it('prepares the page before the setup files of the project, and captures before theirs clean up', () => {
    const { setupFiles, provided, warnings } = configure({
      parameters: { fitToContent: false },
      tags: { include: ['visual'] },
    });

    expect(setupFiles).toEqual([
      'vitest-prepare.js',
      'storybook.js',
      'mine.js',
      'vitest-capture.js',
    ]);
    expect(provided).toEqual({
      probaraStorybook: { defaults: { fitToContent: false }, tags: { include: ['visual'] } },
    });
    expect(warnings).toEqual([]);
  });

  it('adds the reporter once, and keeps the one the config lists', () => {
    const added = configure().reporters;
    expect(added).toEqual(['default', expect.any(ProbaraVitestReporter)]);
    expect(configure({}, { reporters: added }).reporters).toHaveLength(2);

    for (const own of ['@probara/vitest-reporter', ['@probara/vitest-reporter', {}]]) {
      expect(configure({}, { reporters: [own] }).reporters).toEqual([own]);
    }
  });

  it('leaves a run that watches as it is, as the one of the Storybook interface', () => {
    expect(configure({}, { watch: true })).toMatchObject({
      reporters: ['default'],
      setupFiles: ['storybook.js', 'mine.js'],
      warnings: [],
    });
  });

  it('warns about a project without the Storybook addon, and leaves it as it is', () => {
    const { warnings, setupFiles } = configure({}, { plugins: [{ name: 'other' }] });

    expect(warnings).toEqual([expect.stringContaining('has no storybookTest()')]);
    expect(setupFiles).toEqual(['storybook.js', 'mine.js']);
  });

  it('refuses a wrong default when the config loads', () => {
    const wrong = { parameters: { theme: 'dark' } } as unknown as ProbaraStorybookOptions;
    expect((): Plugin => probaraStorybook(wrong)).toThrow('"theme" is no option');
  });
});
