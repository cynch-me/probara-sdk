import type { ProbaraStoryDefaults, ProbaraStoryTags } from './parameters.js';

/** The key the plugin provides its settings under, for the browser. */
export const SETTINGS_KEY = 'probaraStorybook';

export interface VitestSettings {
  defaults?: ProbaraStoryDefaults | undefined;
  tags?: ProbaraStoryTags | undefined;
}

declare module 'vitest' {
  interface ProvidedContext {
    [SETTINGS_KEY]: VitestSettings;
  }
}
