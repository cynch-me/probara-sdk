import { probaraTestRunner } from '@probara/storybook/test-runner';

export default probaraTestRunner({ parameters: { tag: 'storybook' }, tags: { exclude: ['wip'] } });
