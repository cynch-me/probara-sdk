/**
 * The provided key of what a worker needs to repeat the tests the project does not know
 * (`repeatNewTests`), as JSON; `''` when none is repeated. Shared by both sides, and loads nothing.
 */
import type { RepeatPlan } from '@probara/core';

export const NEW_TESTS_KEY = 'probaraNewTests' as const;

declare module 'vitest' {
  interface ProvidedContext {
    /** How to repeat the new tests of the run, as JSON (see `new-tests.ts`); `''` for none. */
    probaraNewTests: string;
  }
}

export interface NewTestSettings {
  plan: RepeatPlan;
  projectCodes: string[];
  keyIncludesFile: boolean;
  /** The directory the file of a key is relative to: the Vitest root. */
  rootDir: string;
  /** The file every worker adds its counts of tests to, for the limit of new tests of the run. */
  countsFile: string;
}
