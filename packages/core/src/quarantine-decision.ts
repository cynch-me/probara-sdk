/**
 * The decision about the exit code of a run, from the policy of each project its failures belong to.
 * The reporter decides before it sends its last reports; a dry run decides and sends nothing.
 */
import type { ReportResultEntry } from './api.js';
import type { ProbaraClient } from './client.js';
import type { ResolvedConfig } from './config.js';
import {
  judge,
  type JudgedFailure,
  type QuarantineSummary,
  type RunOutcome,
} from './quarantine.js';
import type { TestResultInput } from './result.js';
import { caseUrlOf } from './runtime.js';
import {
  quarantineMatcher,
  readStabilityPolicy,
  type QuarantineMatcher,
} from './stability-policy.js';

export interface QuarantineDecider {
  /**
   * The quarantined tests of a project; `undefined` when the project does not use quarantine.
   * Rejects, every time, when Probara could not say.
   */
  readonly quarantinedIn: (projectId: string) => Promise<QuarantineMatcher | undefined>;
  /**
   * What quarantine decides about `outcome`, before the last reports are sent: an `excused` run
   * still has to be recorded. `undefined` for a run that did not fail.
   */
  readonly decide: (outcome: RunOutcome | undefined) => Promise<QuarantineSummary | undefined>;
}

export interface QuarantineDeciderOptions {
  config: ResolvedConfig;
  policyClient: ProbaraClient;
  /** The repository the upload of the results names; asked once, when a policy is read. */
  readonly repository: () => Promise<string | null | undefined>;
  /** The entries a result is reported with, one per linked case; none when it cannot be. */
  readonly entriesOf: (input: TestResultInput) => readonly ReportResultEntry[];
  readonly titleOf: (input: TestResultInput) => string;
  /** The project an entry goes to; `undefined` when it is not sent. */
  readonly projectOf: (entry: ReportResultEntry) => string | undefined;
  /** What the message of an error may say. */
  readonly describeError: (error: unknown) => string;
}

export function createQuarantineDecider({
  config,
  policyClient,
  repository,
  entriesOf,
  titleOf,
  projectOf,
  describeError,
}: QuarantineDeciderOptions): QuarantineDecider {
  /** The quarantined tests of each project, read once: when its first failure is judged. */
  const matchers = new Map<string, Promise<QuarantineMatcher | undefined>>();

  function quarantinedIn(projectId: string): Promise<QuarantineMatcher | undefined> {
    const known = matchers.get(projectId);
    if (known !== undefined) return known;
    const reading = repository()
      .then((name) => readStabilityPolicy(policyClient, projectId, config, name))
      .then((policy) =>
        policy.quarantineEnabled ? quarantineMatcher(policy.quarantined) : undefined,
      );
    // Whoever needs it handles the failure: a report goes without the mark, the decision warns.
    reading.catch(() => undefined);
    matchers.set(projectId, reading);
    return reading;
  }

  async function decide(outcome: RunOutcome | undefined): Promise<QuarantineSummary | undefined> {
    if (outcome === undefined) return undefined;
    const { failures, flakyNewTests = [], otherFailures = [], originalExitCode } = outcome;
    const failed = failures.length + flakyNewTests.length + otherFailures.length > 0;
    if (!failed && !((originalExitCode ?? 0) > 0)) return undefined;
    const code = originalExitCode === undefined || originalExitCode === 0 ? 1 : originalExitCode;
    let mode = config.quarantine;
    let unreadable: string | undefined;
    const policy = { enabled: false };
    /** The entries of `input` with the quarantined test of each. */
    const judged = async (input: TestResultInput, useQuarantine: boolean) => {
      const entries: JudgedFailure['entries'][number][] = [];
      for (const entry of entriesOf(input)) {
        const projectId = projectOf(entry);
        const matcher =
          useQuarantine && projectId !== undefined ? await quarantinedIn(projectId) : undefined;
        policy.enabled ||= matcher !== undefined;
        const test = matcher?.(entry);
        const caseDisplayId =
          test?.caseDisplayId ??
          entry.caseDisplayId ??
          (entry.automationKey === undefined ? undefined : matcher?.caseOf(entry.automationKey));
        const url =
          caseDisplayId === undefined || projectId === undefined
            ? undefined
            : caseUrlOf(config, projectId, caseDisplayId);
        entries.push({ entry, test, caseDisplayId, url });
      }
      return { title: titleOf(input), line: input.line, entries };
    };
    const judgedAll = (useQuarantine: boolean) =>
      Promise.all(failures.map((input) => judged(input, useQuarantine)));
    let judgedFailures: JudgedFailure[];
    try {
      judgedFailures = await judgedAll(mode !== 'off');
      if (failures.length > 0 && !policy.enabled) mode = 'off';
    } catch (error) {
      unreadable = describeError(error);
      judgedFailures = await judgedAll(false);
    }
    const decision = judge({
      mode,
      failures: judgedFailures,
      flakyNewTests: await Promise.all(flakyNewTests.map((input) => judged(input, false))),
      otherFailures,
      originalExitCode: code,
    });
    if (unreadable !== undefined) {
      return { ...decision, status: 'unavailable', reason: unreadable };
    }
    return decision.status === 'excused' && outcome.exitCodeFixed !== undefined
      ? {
          ...decision,
          status: 'blocked',
          wouldExcuse: true,
          reason: outcome.exitCodeFixed,
          exitCode: decision.originalExitCode,
        }
      : decision;
  }

  return { quarantinedIn, decide };
}
