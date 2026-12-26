import { probaraSnap } from '@probara/storybook';

function menu({ theme, label = 'Open' }) {
  const button = globalThis.document.createElement('button');
  button.style.cssText = `all: unset; display: block; width: 100px; height: 20px; background: ${theme === 'dark' ? 'black' : 'teal'}`;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => {
    button.style.width = '200px';
  });
  return button;
}

export default {
  title: 'Menu',
  tags: ['ui'],
  render: (args, { globals }) => menu({ ...args, theme: globals.theme }),
};

export const Primary = { parameters: { probara: { diff: 'strict' } } };

export const InThemes = {
  parameters: { probara: { modes: { light: { theme: 'light' }, dark: { theme: 'dark' } } } },
};

export const OpenMenu = {
  play: async (context) => {
    await probaraSnap(context, 'closed');
    context.canvasElement.querySelector('button').click();
  },
};
