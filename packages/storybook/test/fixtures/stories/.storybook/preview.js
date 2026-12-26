export default {
  globalTypes: { theme: { description: 'Theme' } },
  initialGlobals: { theme: 'light' },
  parameters: {
    viewport: {
      options: { phone: { name: 'Phone', styles: { width: '390px', height: '844px' } } },
    },
    probara: { diff: 'strict' },
  },
  decorators: [
    (story, { globals }) => {
      const frame = globalThis.document.createElement('div');
      frame.style.cssText = `padding: 10px; background: ${globals.theme === 'dark' ? 'black' : 'white'}`;
      frame.append(story());
      return frame;
    },
  ],
};
