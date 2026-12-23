/**
 * The script-tag build of the whole of `@probara/browser`, with tracing, logs and metrics, on the
 * global `Probara`.
 */
import * as Probara from './index.js';
import { installScript } from './script-api.js';
import { init } from './script-replay.js';

export * from './index.js';
export { init };

installScript({ ...Probara, init });
