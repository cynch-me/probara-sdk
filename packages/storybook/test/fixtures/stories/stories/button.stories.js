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

export const Primary = { tags: ['first'] };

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

/** The parameters of another tool, under the ones of the preview. */
export const Moved = {
  parameters: { chromatic: { modes: { night: { theme: 'dark' } }, delay: 300 } },
};

export const MovedDisabled = { parameters: { chromatic: { disableSnapshot: true } } };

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

/** The viewport of a story of Storybook 8. */
export const DefaultViewport = {
  parameters: { viewport: { defaultViewport: 'phone', defaultOrientation: 'landscape' } },
};

let visits = 0;

/** Passes the second time it renders. */
export const Flaky = {
  args: { width: 70 },
  tags: ['flaky', 'retried'],
  play: () => {
    visits += 1;
    if (visits === 1) throw new Error('the first render failed');
  },
};

export const Broken = {
  args: { width: 60 },
  tags: ['retried'],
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

/** A portal at the end of the page, as an open menu leaves one, when the hooks are called. */
export const Hooks = {
  play: () => {
    const portal = globalThis.document.createElement('div');
    portal.className = 'after-story';
    portal.style.cssText = 'position: fixed; width: 0; height: 0';
    globalThis.document.body.append(portal);
  },
  parameters: {
    probara: {
      fitToContent: { padding: 0, zoom: 1 },
      before: ({ canvasElement }) => {
        canvasElement.querySelector('button').style.width = '180px';
      },
      after: () => {
        globalThis.document.querySelector('.after-story').remove();
      },
    },
  },
};

async function refused(context, element, reason) {
  const said = await probaraSnap(context, reason, { element, padding: 4, timeout: 500 }).then(
    () => 'nothing',
    (error) => String(error),
  );
  if (isProbaraSnap() && !(said.includes(element) && said.includes(reason))) {
    throw new Error(`the element "${element}" was refused with: ${said}`);
  }
}

/** Markup outside of the story, before it and with a button of its own, as a menu in a portal has. */
export const Element = {
  play: async (context) => {
    const portal = globalThis.document.createElement('div');
    portal.className = 'portal';
    portal.style.cssText = 'width: 60px; height: 30px';
    portal.append(box({ width: 50, height: 10, color: 'gold' }));
    globalThis.document.body.prepend(portal);
    const hidden = globalThis.document.createElement('i');
    hidden.className = 'hidden';
    hidden.style.cssText = 'display: block; width: 50px; height: 50px; visibility: hidden';
    context.canvasElement.append(hidden);
    try {
      await probaraSnap(context, 'button', { element: 'button', padding: 4 });
      await probaraSnap(context, 'portal', { element: '.portal' });
      await refused(context, '.hidden', 'is hidden or has no size');
      await refused(context, '.sb-wrapper button', 'no element matches');
    } finally {
      portal.remove();
      hidden.remove();
    }
  },
};

/** A story that renders nothing but a portal, as an open dialog does, in the white frame of the preview. */
export const Portal = {
  render: () => {
    const dialog = box({ width: 60, height: 30, color: 'gold' });
    dialog.className = 'dialog';
    dialog.style.position = 'absolute';
    dialog.style.left = '200px';
    dialog.style.top = '100px';
    globalThis.document.body.append(dialog);
    return globalThis.document.createElement('div');
  },
  parameters: {
    probara: {
      after: () => {
        for (const dialog of globalThis.document.querySelectorAll('.dialog')) dialog.remove();
      },
    },
  },
};

export const Captured = {
  render: () => box({ width: isProbaraSnap() ? 130 : 70 }),
  parameters: { probara: { fitToContent: { padding: 0, zoom: 1 }, ariaSnapshot: true } },
};
