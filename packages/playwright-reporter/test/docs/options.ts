/**
 * The real option list of the reporter, read from its types with the TypeScript compiler
 * (`@probara/test-support/docs/options`): every property of `ProbaraPlaywrightOptions`, and every
 * `PROBARA_*` variable the source of core and of the reporter reads.
 */
import { join } from 'node:path';
import {
  optionsOf,
  variablesInSource as variablesIn,
  type OptionEntry,
} from '@probara/test-support/docs/options';
import { PACKAGE_DIR } from './markdown.js';

export type { OptionEntry } from '@probara/test-support/docs/options';

/** Every option of `ProbaraPlaywrightOptions`, in declaration order. */
export function realOptions(): OptionEntry[] {
  return optionsOf(PACKAGE_DIR, 'ProbaraPlaywrightOptions');
}

/**
 * Variables the reporter or `probara run` sets for the processes it starts: they are not the user's.
 * `PROBARA_REPEAT_LIMITS_DIR` names the folder that tells the copies of a new test whether to run,
 * `PROBARA_TEST_CONTEXT_FILE` names the file the run of the test context is handed over in, and the
 * others how `probara run` hears the decision of the reporter.
 */
const SET_BY_THE_REPORTER = new Set([
  'PROBARA_TEST_CONTEXT_FILE',
  'PROBARA_REPEAT_LIMITS_DIR',
  'PROBARA_RUN_COMMAND',
  'PROBARA_RUN_DRY_RUN',
  'PROBARA_RUN_VERDICT_FILE',
]);
/** Set by one job of a merge queue, never in a configuration file: `docs/snap.md` names it. */
const WITHOUT_AN_OPTION = new Set(['PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS']);

/** Every `PROBARA_*` variable the source of core and of the reporter reads, for the user to set. */
export function variablesInSource(): string[] {
  return variablesIn([join(PACKAGE_DIR, 'src'), join(PACKAGE_DIR, '..', 'core', 'src')]).filter(
    (variable) => !SET_BY_THE_REPORTER.has(variable) && !WITHOUT_AN_OPTION.has(variable),
  );
}
