/**
 * What the plugin (`plugin.ts`) and the formatter tell each other about the repeats of new
 * scenarios. Both run in the process of cucumber-js, each loaded by its own name, so they meet on
 * the global object: the formatter leaves its setup, the plugin answers with what it repeats.
 */
import type { ProbaraOptions, RuntimeOptions } from '@probara/core';

/** What the plugin repeats in this run. */
export interface RepeatedScenarios {
  /** The ids of the pickles that run more than once. */
  readonly pickles: ReadonlySet<string>;
  /** Whether a new scenario that both passed and failed fails the run. */
  readonly failOnFlaky: boolean;
}

export interface RepeatChannel {
  /** The options of the formatter; none when it did not start or does not report. */
  core?: (ProbaraOptions & RuntimeOptions) | undefined;
  cwd?: string;
  rootDir?: string;
  repeated?: RepeatedScenarios | undefined;
}

const CHANNEL = Symbol.for('@probara/cucumber-reporter/repeats/v1');

export function repeatChannel(): RepeatChannel {
  const holder = globalThis as { [CHANNEL]?: RepeatChannel | undefined };
  const channel = holder[CHANNEL] ?? {};
  holder[CHANNEL] = channel;
  return channel;
}
