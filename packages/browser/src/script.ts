/**
 * The script-tag build of the error monitoring of `@probara/browser`, on the global `Probara`.
 */
import * as Probara from './errors.js';
import { installScript } from './script-api.js';
import { init } from './script-replay.js';

export * from './errors.js';
export { init };

installScript({ ...Probara, init });
