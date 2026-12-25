/**
 * The real option list of the reporter, read from its types with the TypeScript compiler
 * (`@probara/test-support/docs/options`): every property of `ProbaraJestOptions`, and every
 * `PROBARA_*` variable the source of core and of the reporter reads.
 */
import { join } from 'node:path';
import {
  optionsOf,
  variablesInSource as variablesIn,
  type OptionEntry,
} from '@probara/test-support/docs/options';
import { PACKAGE_DIR } from './markdown.js';

/** Every option of `ProbaraJestOptions`, in declaration order. */
export function realOptions(): OptionEntry[] {
  return optionsOf(PACKAGE_DIR, 'ProbaraJestOptions');
}

/** Core's Probara Snap settings: Jest runs in Node, takes no screenshot, so it reads none of them. */
const SNAP_VARIABLE = /^PROBARA_SNAP(_|$)/;

/** How `probara run` hears the decision of the reporter: it sets them, not the user. */
const SET_BY_PROBARA_RUN = new Set([
  'PROBARA_RUN_COMMAND',
  'PROBARA_RUN_DRY_RUN',
  'PROBARA_RUN_VERDICT_FILE',
]);

/** Every `PROBARA_*` variable the source of core and of the reporter reads, but the Snap ones. */
export function variablesInSource(): string[] {
  return variablesIn([join(PACKAGE_DIR, 'src'), join(PACKAGE_DIR, '..', 'core', 'src')]).filter(
    (variable) => !SNAP_VARIABLE.test(variable) && !SET_BY_PROBARA_RUN.has(variable),
  );
}
