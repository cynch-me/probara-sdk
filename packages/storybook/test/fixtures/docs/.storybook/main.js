export default {
  stories: ['../src/*.stories.ts'],
  addons: ['@storybook/addon-vitest'],
  framework: '@storybook/html-vite',
  core: { disableTelemetry: true, disableWhatsNewNotifications: true },
};
