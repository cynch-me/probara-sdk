import base from './browser.config.mts';

// The options of probaraSnap, in the browser of browser.config.mts.
export default { ...base, test: { ...base.test, include: ['options/**/*.test.ts'] } };
