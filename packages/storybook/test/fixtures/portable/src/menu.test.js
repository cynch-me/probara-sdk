import { probaraStorySnap } from '@probara/storybook/portable';
import { setProjectAnnotations } from '@storybook/html-vite';
import { composeStories, composeStory } from 'storybook/preview-api';
import { expect, test } from 'vitest';
import * as stories from './menu.stories.js';

const project = setProjectAnnotations([
  { globalTypes: { theme: { description: 'Theme' } }, initialGlobals: { theme: 'light' } },
]);
const { Primary, InThemes, OpenMenu } = composeStories(stories, project, (story, meta, all, name) =>
  composeStory(story, meta, all, undefined, name),
);
const { title } = stories.default;

test('shows the menu', async () => {
  await Primary.run();
  await probaraStorySnap(Primary, { title });
});

test('refuses a story the test did not run', async () => {
  const { Primary: idle } = composeStories(stories, project, (story, meta, all, name) =>
    composeStory(story, meta, all, undefined, name),
  );
  await expect(probaraStorySnap(idle, { title })).rejects.toThrow(
    'the story "menu--primary" did not run: call its run() before',
  );
});

test('follows the theme', async () => {
  await InThemes.run();
  await probaraStorySnap(InThemes, { title });
  expect(globalThis.document.querySelectorAll('button')).toHaveLength(0);
});

test('opens', async () => {
  await OpenMenu.run();
  await probaraStorySnap(OpenMenu, { title });
});
