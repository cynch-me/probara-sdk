import { isProbaraSnap, probaraSnap } from '@probara/storybook';

function box({ width = 100, height = 20, color = 'teal' }) {
  const button = globalThis.document.createElement('button');
  button.style.cssText = `all: unset; display: block; width: ${width}px; height: ${height}px; background: ${color}`;
  button.addEventListener('click', () => {
    button.style.width = `${width * 2}px`;
  });
  return button;
}

export default { title: 'Button', tags: ['ui'], render: box };

export const Primary = {};

export const Themes = {
  parameters: {
    probara: {
      modes: {
        light: { theme: 'light' },
        dark: { theme: 'dark', probara: { diff: 'relaxed' } },
        old: { theme: 'old', disabled: true },
      },
    },
  },
};

export const Phone = {
  render: () => {
    const page = box({ width: 0, height: 50 });
    page.style.width = '100vw';
    page.style.margin = '-10px';
    return page;
  },
  parameters: {
    probara: {
      fitToContent: { padding: 0, zoom: 1 },
      modes: {
        phone: { viewport: 'phone' },
        turned: { viewport: { value: 'phone', isRotated: true } },
      },
    },
  },
};

export const Disabled = { parameters: { probara: { disable: true } } };

export const WorkInProgress = { tags: ['wip'] };

export const Clicked = {
  play: async (context) => {
    context.canvasElement.querySelector('button').click();
    await probaraSnap(context, 'open', { fitToContent: { padding: 0, zoom: 1 } });
  },
};

export const ClickedInModes = {
  ...Clicked,
  parameters: { probara: { modes: { dark: { theme: 'dark' } } } },
};

export const Broken = {
  play: () => {
    throw new Error('the play function failed');
  },
};

export const Wide = { args: { width: 1500, height: 30 } };

export const Whole = {
  args: { height: 1400 },
  parameters: { probara: { fitToContent: false } },
};

export const Media = {
  render: () => {
    const button = box({});
    button.style.background = 'light-dark(teal, gold)';
    button.style.colorScheme = 'light dark';
    return button;
  },
  parameters: {
    probara: {
      fitToContent: { padding: 0, zoom: 1 },
      modes: {
        day: { probara: { colorScheme: 'light' } },
        night: { probara: { colorScheme: 'dark', reducedMotion: true } },
      },
    },
  },
};

export const Hooks = {
  parameters: {
    probara: {
      fitToContent: { padding: 0, zoom: 1 },
      before: ({ canvasElement }) => {
        canvasElement.querySelector('button').style.width = '180px';
      },
    },
  },
};

export const Captured = {
  render: () => box({ width: isProbaraSnap() ? 130 : 70 }),
  parameters: { probara: { fitToContent: { padding: 0, zoom: 1 }, ariaSnapshot: true } },
};
