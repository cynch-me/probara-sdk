/**
 * The real option list of the reporter, read from its types with the TypeScript compiler
 * (`@probara/test-support/docs/options`): every property of `ProbaraVitestOptions`, and every `PROBARA_*` variable the
 * source of core and of the reporter reads.
 */
import { join } from 'node:path';
import {
  optionsOf,
  variablesInSource as variablesIn,
  type OptionEntry,
} from '@probara/test-support/docs/options';
import { PACKAGE_DIR } from './markdown.js';

/** Every option of `ProbaraVitestOptions`, in declaration order. */
export function realOptions(): OptionEntry[] {
  return optionsOf(PACKAGE_DIR, 'ProbaraVitestOptions');
}

/** Set by one job of a merge queue, never in a configuration file: `docs/snap.md` names it. */
const WITHOUT_AN_OPTION = new Set(['PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS']);

/** Every `PROBARA_*` variable the source of core and of the reporter reads, that has an option. */
export function variablesInSource(): string[] {
  return variablesIn([join(PACKAGE_DIR, 'src'), join(PACKAGE_DIR, '..', 'core', 'src')]).filter(
    (variable) => !WITHOUT_AN_OPTION.has(variable),
  );
}
