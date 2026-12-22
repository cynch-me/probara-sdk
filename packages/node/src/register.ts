/**
 * `node --import @probara/node/register app.js`: lets the SDK see inside the libraries the app loads,
 * ES modules too. `init` still starts the SDK.
 */
import { installLoadHooks } from './instrumentation/load.js';

installLoadHooks({ modules: true });
