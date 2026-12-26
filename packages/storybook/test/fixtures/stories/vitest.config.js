import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { probaraStorybook } from '@probara/storybook/vitest';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: { fs: { strict: false } },
  plugins: [
    storybookTest({ configDir: '.storybook', tags: { exclude: ['flaky'] } }),
    probaraStorybook({ parameters: { tag: 'storybook' }, tags: { exclude: ['wip'] } }),
  ],
  test: {
    name: 'storybook',
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
    },
  },
});
