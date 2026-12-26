/**
 * The Vitest plugin: a screenshot of every story the Storybook addon runs as a test, once its play function ended. It
 * registers two setup files in the project of the stories, around the ones of Storybook and of the user, and the Probara
 * reporter, which uploads the screenshots when the run ends.
 */
import { fileURLToPath } from 'node:url';
import ProbaraVitestReporter, { type ProbaraVitestOptions } from '@probara/vitest-reporter';
import type { Plugin } from 'vitest/config';
import { MEDIA_COMMAND, mediaCommand } from './media-command.js';
import { checkParameters, type ProbaraStoryDefaults, type ProbaraStoryTags } from './parameters.js';
import { SETTINGS_KEY } from './vitest-settings.js';

export type { ProbaraStoryDefaults, ProbaraStoryTags } from './parameters.js';

/** The plugin of `@storybook/addon-vitest`, which makes a test of each story. */
const STORYBOOK_PLUGIN = 'vite-plugin-storybook-test';
const REPORTER = '@probara/vitest-reporter';
/** What the setup files of this package and of the reporter import: found late, Vite reloads the tests. */
const BROWSER_MODULES = [
  '@probara/core/browser',
  '@probara/core/metadata',
  `${REPORTER}/browser`,
  `${REPORTER} > @vitest/pretty-format`,
  'storybook/internal/csf',
];

/** Options of {@link probaraStorybook}. */
export interface ProbaraStorybookOptions {
  /** Defaults of every story, under the `probara` parameters of the preview, the components and the stories. */
  parameters?: ProbaraStoryDefaults | undefined;
  /** The stories to capture, by their tags. The others still run as tests. */
  tags?: ProbaraStoryTags | undefined;
  /**
   * Options of the `@probara/vitest-reporter` this plugin adds. A config that lists the reporter itself keeps its own, and
   * these are not used.
   */
  reporter?: ProbaraVitestOptions | undefined;
}

function hasReporter(reporters: readonly unknown[]): boolean {
  return reporters.some((entry) => {
    const reporter: unknown = Array.isArray(entry) ? entry[0] : entry;
    return reporter === REPORTER || reporter instanceof ProbaraVitestReporter;
  });
}

/**
 * Captures every story for Probara Snap: add it next to `storybookTest()` in the plugins of the Vitest project of your
 * stories. A run that watches captures nothing.
 *
 * @throws on an option that is not valid.
 */
export function probaraStorybook(options: ProbaraStorybookOptions = {}): Plugin {
  const { parameters: defaults, tags, reporter } = options;
  if (defaults !== undefined) checkParameters(defaults);
  const built = (name: string) => fileURLToPath(new URL(`./${name}.js`, import.meta.url));
  return {
    name: '@probara/storybook',
    config: () => ({
      optimizeDeps: {
        include: [
          '@probara/storybook',
          ...BROWSER_MODULES.map((name) => `@probara/storybook > ${name}`),
        ],
      },
      test: { browser: { commands: { [MEDIA_COMMAND]: mediaCommand } } },
    }),
    configureVitest({ vitest, project }) {
      if (vitest.config.watch) return;
      if (!project.vite.config.plugins.some(({ name }) => name === STORYBOOK_PLUGIN)) {
        vitest.logger.warn(
          `[probara] the project "${project.name}" has no storybookTest() of @storybook/addon-vitest: none of its stories is captured`,
        );
        return;
      }
      project.config.setupFiles.unshift(built('vitest-prepare'));
      project.config.setupFiles.push(built('vitest-capture'));
      project.provide(SETTINGS_KEY, {
        ...(defaults === undefined ? {} : { defaults }),
        ...(tags === undefined ? {} : { tags }),
      });
      const reporters = vitest.config.reporters as unknown[];
      if (!hasReporter(reporters)) {
        reporters.push(new ProbaraVitestReporter({ snap: true, ...reporter }));
      }
    },
  };
}
