/**
 * What a CI job asks Probara about the stability of the tests of a project: which ones are
 * quarantined where its results belong, how often a new test is repeated, and which tests the
 * project already knows. Every page is read; anything that goes wrong rejects, and the caller keeps
 * the original result of the tests.
 */
import type {
  QuarantinedTest,
  StabilityKnownTest,
  StabilityPolicyPage,
  StabilityPolicyRequest,
} from './api.js';
import { ProbaraApiError, type ProbaraClient } from './client.js';
import type { ResolvedConfig } from './config.js';
import { clientOf, type RuntimeOptions } from './runtime.js';
import type { Logger } from './logger.js';

/** The policy of a project for one environment, variant and set of configurations. */
export type StabilityPolicy = Omit<StabilityPolicyPage, 'nextCursor'>;

/** More pages than any project has: 5000 tests each. */
const MAX_PAGES = 200;
/** A policy that does not answer soon is not worth holding the end of a test run for. */
const POLICY_TIMEOUT_MS = 10_000;
const POLICY_RETRIES = 2;

/** `logger` with every level written at debug: what a failure means is the caller's to say. */
function debugOnly(logger: Logger): Logger {
  const debug = (message: string) => {
    logger.debug(message);
  };
  return { debug, info: debug, warn: debug, error: debug };
}

/** The client of the policy reads: quick to give up, its retries logged at debug. */
export function policyClientOf(
  config: ResolvedConfig,
  options: RuntimeOptions,
  logger: Logger,
): ProbaraClient {
  return clientOf(
    {
      ...config,
      timeoutMs: Math.min(config.timeoutMs, POLICY_TIMEOUT_MS),
      maxRetries: Math.min(config.maxRetries, POLICY_RETRIES),
    },
    options,
    debugOnly(logger),
    (message) => {
      logger.warn(message);
    },
  );
}

async function everyPage<Page extends { nextCursor: string | null }>(
  read: (cursor: string | undefined) => Promise<Page>,
): Promise<Page[]> {
  const pages: Page[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await read(cursor);
    pages.push(page);
    if (page.nextCursor === null) return pages;
    if (seen.has(page.nextCursor) || pages.length >= MAX_PAGES) {
      throw new ProbaraApiError('Probara answered pages without end', {
        status: 200,
        code: 'invalid_response',
        retryable: false,
      });
    }
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

/**
 * Where the results of `projectId` go, named as its report names it: the run they are added to,
 * whose own environment and configurations count, or those of the run its report creates.
 */
function placeOf(
  { projectId: main, projects, run: mainRun, fork }: PolicyConfig,
  projectId: string,
): Omit<StabilityPolicyRequest, 'variant' | 'cursor'> {
  const run =
    projectId === main ? mainRun : projects.find((other) => other.projectId === projectId)?.run;
  if (run === undefined) return {};
  // Probara puts the results of a fork in a run of their own, whatever run the report names.
  if ('ulid' in run) return fork === undefined ? { runUlid: run.ulid } : {};
  const { environmentId, environment, configurationUlids, configurations = [] } = run;
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(environment === undefined ? {} : { environment }),
    ...(configurationUlids.length === 0 ? {} : { configurationUlids: [...configurationUlids] }),
    ...(configurations.length === 0
      ? {}
      : { configurations: configurations.map(({ group, name }) => ({ group, name })) }),
  };
}

type PolicyConfig = Pick<
  ResolvedConfig,
  'projectId' | 'projects' | 'run' | 'fork' | 'upload' | 'source'
>;

/**
 * The policy of `projectId` where the results of `config` belong: those of `repository`, else of
 * the one its source names, so the quarantine of another repository excuses none of them. Rejects
 * when it cannot be read.
 */
export async function readStabilityPolicy(
  client: ProbaraClient,
  projectId: string,
  config: PolicyConfig,
  repository: string | null | undefined = config.source.repository,
): Promise<StabilityPolicy> {
  const { variant } = config.upload;
  const where: StabilityPolicyRequest = {
    ...placeOf(config, projectId),
    ...(variant === undefined ? {} : { variant }),
    ...(repository === undefined || repository === null ? {} : { repository }),
  };
  const pages = await everyPage((cursor) =>
    client.readStabilityPolicy(projectId, {
      ...where,
      ...(cursor === undefined ? {} : { cursor }),
    }),
  );
  const [first] = pages;
  if (first === undefined) throw new Error('unreachable: a policy has a first page');
  return {
    quarantineEnabled: first.quarantineEnabled,
    repeatNewTests: first.repeatNewTests,
    quarantined: pages.flatMap((page) => page.quarantined),
  };
}

/** Every test `projectId` knows. Rejects when the list cannot be read whole. */
export async function readKnownTests(
  client: ProbaraClient,
  projectId: string,
): Promise<StabilityKnownTest[]> {
  const pages = await everyPage((cursor) =>
    client.listStabilityKnownTests(projectId, cursor === undefined ? {} : { cursor }),
  );
  return pages.flatMap((page) => page.items);
}

/** What names a test for the policy: a report entry, or anything with the same fields. */
export interface PolicyTest {
  caseDisplayId?: string | undefined;
  automationKey?: string | undefined;
  parameters?: Readonly<Record<string, string>> | undefined;
}

export interface QuarantineMatcher {
  /** Finds the quarantined test `test` is, if any. */
  (test: PolicyTest): QuarantinedTest | undefined;
  /** The case of an automation key the policy names, whatever parameters it quarantines. */
  caseOf(automationKey: string): string | undefined;
}

type Combination = Readonly<Record<string, string>>;

/** What tells `parameters` apart from the other combinations of `test`. */
function combinationOf({ parameterNames }: QuarantinedTest, parameters: Combination): Combination {
  return Object.fromEntries(
    Object.entries(parameters).filter(([name]) => parameterNames.includes(name)),
  );
}

function isSameCombination(one: Combination, other: Combination): boolean {
  const names = Object.keys(one);
  return (
    names.length === Object.keys(other).length &&
    names.every((name) => Object.hasOwn(other, name) && one[name] === other[name])
  );
}

/** Whether somebody said that this combination of `test` is never quarantined. */
function isExcepted(test: QuarantinedTest, parameters: Combination): boolean {
  if (test.parameters !== null) return false;
  const combination = combinationOf(test, parameters);
  return (test.exceptParameters ?? []).some((except) => isSameCombination(except, combination));
}

/**
 * Matches tests against the quarantined ones: by case when the test names one, else by automation
 * key, like Probara matches a result. Of the parameters of the test, those the policy names count, and
 * they are the quarantined combination exactly: a part of it, or a wider one, is another test.
 */
export function quarantineMatcher(quarantined: readonly QuarantinedTest[]): QuarantineMatcher {
  const byCase = new Map<string, QuarantinedTest[]>();
  const byKey = new Map<string, QuarantinedTest[]>();
  const add = (map: Map<string, QuarantinedTest[]>, key: string, test: QuarantinedTest) => {
    map.set(key, [...(map.get(key) ?? []), test]);
  };
  for (const test of quarantined) {
    add(byCase, test.caseDisplayId.toUpperCase(), test);
    if (test.automationKey !== null) add(byKey, test.automationKey, test);
  }
  const match = ({ caseDisplayId, automationKey, parameters = {} }: PolicyTest) => {
    const candidates =
      caseDisplayId === undefined
        ? byKey.get(automationKey ?? '')
        : byCase.get(caseDisplayId.trim().toUpperCase());
    // An exception wins over what another entry of the same case says.
    if (candidates?.some((test) => isExcepted(test, parameters)) === true) return undefined;
    return candidates?.find(
      (test) =>
        test.parameters === null ||
        isSameCombination(test.parameters, combinationOf(test, parameters)),
    );
  };
  return Object.assign(match, {
    caseOf: (automationKey: string) => byKey.get(automationKey)?.[0]?.caseDisplayId,
  });
}
