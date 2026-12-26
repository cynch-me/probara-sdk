import base from './browser-3.config.mts';

// The options of probaraSnap, in the browser of browser-3.config.mts.
export default { ...base, test: { ...base.test, include: ['options/**/*.test.ts'] } };
