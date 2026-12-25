import { getJestConfig } from '@storybook/test-runner';

export default {
  ...getJestConfig(),
  reporters: ['default', '@probara/storybook/test-runner-reporter'],
};
