import { resolve } from 'node:path';
import type { ResultStatus } from './api.js';
import { detectCiContext } from './ci-context.js';
import { envReader } from './ci.js';
import { MAX_RETRIES, MAX_TIMEOUT_MS } from './client.js';
import {
  EMAIL_PATTERN,
  MAX_ASSIGN_FAILED_TO_EMAILS,
  MAX_CONFIGURATION_NAME_LENGTH,
  MAX_EMAIL_LENGTH,
  MAX_CONFIGURATION_ULIDS,
  MAX_CONFIGURATIONS,
  MAX_ENVIRONMENT_NAME_LENGTH,
  MAX_MILESTONE_REFERENCE_LENGTH,
  MAX_PLAN_REFERENCE_LENGTH,
  MAX_RESULTS_PER_REPORT,
  MAX_RUN_DESCRIPTION_LENGTH,
  MAX_RUN_NAME_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  MAX_VARIANT_LENGTH,
  ULID_PATTERN,
} from './limits.js';
import { isIssueUrlTemplate } from './links.js';
import {
  isKnownStatusName,
  isResultStatus,
  isStatusSlug,
  RESULT_STATUSES,
} from './result-statuses.js';
import { sanitizeRunSource, type CiSource, type RunSource } from './source.js';
import { forkJobOf, pullRequestOrigin, type ForkJob } from './fork-credential.js';
import { toMultiline, toSingleLine, truncate } from './text.js';

/** A configuration value of a run by name: the value `name` of the configuration group `group`. */
export interface RunConfiguration {
  group: string;
  name: string;
}

/**
 * The run a report goes into: reuse one (`ulid`) or describe the one to create. The environment,
 * milestone and configurations take a ULID (`environmentId`...) or a name (`environment`...), never
 * both.
 */
export interface ProbaraRunOptions {
  ulid?: string | undefined;
  name?: string | undefined;
  /** `PROBARA_RUN_DESCRIPTION`. */
  description?: string | undefined;
  environmentId?: string | undefined;
  /** `PROBARA_ENVIRONMENT`: the environment by name, created in the project when none matches. */
  environment?: string | undefined;
  milestoneId?: string | undefined;
  /** `PROBARA_MILESTONE`: the milestone by display id (`M-3`) or exact name. */
  milestone?: string | undefined;
  /**
   * `PROBARA_PLAN`: the test plan by display id (`PLAN-2`) or exact name. The new run starts with
   * the cases the plan selects.
   */
  plan?: string | undefined;
  configurationUlids?: readonly string[] | undefined;
  /**
   * `PROBARA_CONFIGURATIONS` (`Browser=Chrome,OS=Linux`): configuration values by group and value
   * name, each group once.
   */
  configurations?: readonly RunConfiguration[] | undefined;
  tags?: readonly string[] | undefined;
  /**
   * `PROBARA_RUN_ULIDS` (`WEB=01J…,API=01J…`): the run to reuse in each project, by project code,
   * such as the runs `probara run create --project WEB` created for the shards of a CI job. The
   * run of the configured project counts as `ulid`; a project without one gets a new run.
   */
  ulids?: Readonly<Record<string, string>> | undefined;
}

/**
 * Options of a reporter. Each one falls back to its `PROBARA_*` variable, then to its default;
 * an `undefined` option never overwrites the environment.
 */
export interface ProbaraOptions {
  /** `PROBARA_ENABLED`. `false` turns reporting off. */
  enabled?: boolean | undefined;
  /** `PROBARA_API_TOKEN`. */
  apiToken?: string | undefined;
  /**
   * `PROBARA_GITHUB_TOKEN`, else `GITHUB_TOKEN`. For a pull request from a fork in GitHub Actions,
   * which gets no API token: the token of the job, exchanged at Probara for a short credential that
   * only reports this workflow run. Never used when there is an API token.
   */
  githubToken?: string | undefined;
  /** `PROBARA_PROJECT`: the project code (capital letters and digits), such as `SHOP`. */
  projectId?: string | undefined;
  /** `PROBARA_BASE_URL`. Defaults to `https://app.probara.net`. */
  baseUrl?: string | undefined;
  /**
   * `PROBARA_RUN_*`, `PROBARA_ENVIRONMENT(_ID)`, `PROBARA_MILESTONE(_ID)`, `PROBARA_PLAN`,
   * `PROBARA_CONFIGURATIONS`, `PROBARA_CONFIGURATION_ULIDS`.
   */
  run?: ProbaraRunOptions | undefined;
  /**
   * Overrides the detected CI source field by field (a blank field counts as unset); `false` sends
   * no source. On GitHub Actions the detected source names the workflow run (`provider`,
   * `repository`, `ciRunId`, `ciRunAttempt`): the jobs of one run report into one run. What the CI
   * does not say (always outside a CI) is read from git. Each field has a variable:
   * `PROBARA_BRANCH`, `PROBARA_COMMIT`, `PROBARA_COMMIT_AUTHOR`, `PROBARA_REPOSITORY`,
   * `PROBARA_PULL_REQUEST_NUMBER`, `PROBARA_PULL_REQUEST_URL`, `PROBARA_WORKFLOW`,
   * `PROBARA_CI_RUN_ID`, `PROBARA_CI_RUN_ATTEMPT`, `PROBARA_CI_JOB`, `PROBARA_CI_JOB_URL`,
   * `PROBARA_SHARD`, `PROBARA_BUILD_URL`, `PROBARA_CI_PROVIDER` and `PROBARA_CI`.
   */
  source?: CiSource | false | undefined;
  /**
   * `PROBARA_VARIANT`: separates executions of the same tests that must not be compared with each
   * other, such as `linux` and `windows`. At most 255 characters.
   */
  variant?: string | undefined;
  /**
   * `PROBARA_CODEOWNERS`: the CODEOWNERS file the owners of each test file come from, relative to the
   * repository root. Defaults to the one GitHub (or GitLab) reads.
   */
  codeowners?: string | undefined;
  /**
   * `PROBARA_QUARANTINE`. Whether the failure of a test quarantined in Probara leaves the exit code
   * of the run alone. Defaults to `true`: Probara decides which tests are. `false` turns it off, and
   * `'dry-run'` only says what it would do.
   */
  quarantine?: boolean | 'dry-run' | undefined;
  /**
   * `PROBARA_REPEAT_NEW_TESTS`. Whether a test the project does not know yet is repeated when the
   * project asks for it. Defaults to `true`; `false` never repeats.
   */
  repeatNewTests?: boolean | undefined;
  /** `PROBARA_CREATE_MISSING_CASES`. Defaults to `true`. */
  createMissingCases?: boolean | undefined;
  /** `PROBARA_SUITE_ULID`: the suite created cases go under. */
  suiteUlid?: string | undefined;
  /**
   * `PROBARA_CLOSE_RUN`. Defaults to `true` for a new run, `false` for a reused one. Parallel
   * GitHub Actions jobs share the run of their workflow run: a job that ends after another closed it
   * opens it again. With `false` in all of them, a final job closes it once (`closeRun()`,
   * `probara run close`).
   */
  closeRun?: boolean | undefined;
  /**
   * Whether to close the run of each project, by project code (`{ SHOP: true, WEB: false }`),
   * when `closeRun` is not set; a project it does not list gets the default. What a results file
   * keeps, so an import closes the runs the reporter created and leaves those it reused open.
   */
  closeRuns?: Readonly<Record<string, boolean>> | undefined;
  /** Directory test file paths are relative to. Defaults to `process.cwd()`. */
  rootDir?: string | undefined;
  /** `PROBARA_DEBUG`. */
  debug?: boolean | undefined;
  /** The adapter, such as `probara-playwright/0.1.0`, sent in the User-Agent. */
  clientName?: string | undefined;
  /** Results per report, 1..500. Defaults to 500. */
  chunkSize?: number | undefined;
  /** Timeout of one HTTP attempt, 1..600000. Defaults to 30000. */
  timeoutMs?: number | undefined;
  /** Retries of a failed report, 0..10. Defaults to 4. */
  maxRetries?: number | undefined;
  /** `PROBARA_UPLOAD_ATTACHMENTS`. `false` sends no result attachment. Defaults to `true`. */
  uploadAttachments?: boolean | undefined;
  /** Results whose attachments upload at the same time, 1..8. Defaults to 2. */
  attachmentConcurrency?: number | undefined;
  /**
   * `PROBARA_STATUS_MAPPING` (`failed=blocked,timedOut=timeout`): the status each result is sent
   * with instead of its own, by its status or by the name its framework gives it, which wins.
   * Applied before `statusFilter`; a status the test sets itself wins over it.
   */
  statusMapping?: StatusMapping | undefined;
  /**
   * `PROBARA_STATUS_FILTER` (`skipped,known_issue`): results with these statuses (after
   * `statusMapping`) are not sent.
   */
  statusFilter?: readonly string[] | undefined;
  /**
   * `PROBARA_PROJECTS` (`WEB,API`): the codes of the other projects results may be reported to. A
   * result linked to a case of one of them (`WEB-3`) goes into a run of that project; one linked
   * to a case of a project that is neither `projectId` nor listed here is not sent.
   */
  projects?: readonly string[] | undefined;
  /**
   * `PROBARA_RESULTS_FILE`: a JSON file the results that could not be sent are written to at the
   * end (every result, when reporting is off), to send them later with `probara import results`.
   * Relative to the current directory.
   */
  resultsFile?: string | undefined;
  /**
   * `PROBARA_ASSIGN_FAILED_TO` (`ana@example.com,bo@example.com`): emails of members of the
   * organization, at most 20. Every report asks Probara to assign each run case it leaves failed and
   * without an assignee to one of them, in turn; an email that matches no member who can be
   * assigned is counted in a warning. Trimmed, once each ignoring case.
   */
  assignFailedTo?: readonly string[] | undefined;
}

/**
 * Which status a result is sent with (the slug of any status of the organization), by its own status
 * or by the name its framework gives it (`timedOut`), ignoring case.
 */
export type StatusMapping = Readonly<Record<string, string>>;

export type ResolvedRun =
  | { readonly ulid: string }
  | {
      readonly name: string;
      readonly description?: string;
      readonly environmentId?: string;
      readonly environment?: string;
      readonly milestoneId?: string;
      readonly milestone?: string;
      readonly plan?: string;
      readonly configurationUlids: readonly string[];
      readonly configurations?: readonly Readonly<RunConfiguration>[];
      readonly tags: readonly string[];
    };

/** A project results may be reported to besides the configured one, and its run. */
export interface ResolvedProject {
  readonly projectId: string;
  /**
   * A run to reuse (`run.ulids`), or the new run to create: the name, description, environment by
   * name and tags of the configured project's, without its milestone, plan and configurations
   * (defined per project) and its ULIDs.
   */
  readonly run: ResolvedRun;
  /** `closeRun`, else `true` for a new run and `false` for a reused one. */
  readonly closeRun: boolean;
}

/** What the upload of a reporter carries besides the fields of its run source. */
export interface ResolvedUpload {
  readonly ci: boolean;
  readonly pullRequestUrl?: string;
  readonly jobUrl?: string;
  readonly shard?: string;
  readonly machine?: string;
  readonly variant?: string;
}

/** Whether quarantine changes the exit code, only says what it would do, or is off. */
export type QuarantineMode = 'on' | 'dry-run' | 'off';

export interface ResolvedConfig {
  /** Empty for the job of a fork (`fork`), which has none. */
  readonly apiToken: string;
  /** The pull request job of a fork that reports with a credential of its own. */
  readonly fork?: ForkJob;
  readonly projectId: string;
  readonly baseUrl: string;
  readonly run: ResolvedRun;
  readonly source: Readonly<RunSource>;
  /** Whether `source` is sent at all (`source: false` turns it off): git then completes it. */
  readonly sendSource: boolean;
  readonly upload: ResolvedUpload;
  readonly quarantine: QuarantineMode;
  readonly repeatNewTests: boolean;
  /** `codeowners`, when set. */
  readonly codeowners?: string;
  readonly createMissingCases: boolean;
  readonly suiteUlid?: string;
  readonly closeRun: boolean;
  readonly rootDir: string;
  readonly debug: boolean;
  readonly clientName?: string;
  readonly chunkSize: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly uploadAttachments: boolean;
  readonly attachmentConcurrency: number;
  /** By lowercase name. */
  readonly statusMapping: StatusMapping;
  readonly statusFilter: readonly string[];
  /** The other projects results may be reported to (`projects`), in order; empty by default. */
  readonly projects: readonly ResolvedProject[];
  /** The absolute path of `resultsFile`, when set. */
  readonly resultsFile?: string;
  /** The members each report assigns its failed results to (`assignFailedTo`), when set. */
  readonly assignFailedTo?: readonly string[];
}

/**
 * Why reporting is disabled: `disabled` when `enabled` or `PROBARA_ENABLED` turned it off,
 * `not_configured` when neither a token nor a project is set.
 */
export type DisabledCause = 'disabled' | 'not_configured';

export type ConfigResolution =
  | { ok: true; config: ResolvedConfig; warnings: string[] }
  | { ok: false; disabled: true; cause: DisabledCause; reason: string; warnings: string[] }
  | { ok: false; disabled: false; problems: string[]; warnings: string[] };

export interface ResolveConfigContext {
  /** The clock of the default run name. Defaults to the current time. */
  now?: () => Date;
  /**
   * Whether a pull request from a fork may use a credential of its own (`fork`): for what only
   * reads the stability of the project and sends reports.
   */
  forkReports?: boolean;
}

type Env = Readonly<Record<string, string | undefined>>;

const DEFAULT_BASE_URL = 'https://app.probara.net';
export const TOKEN_MISSING = 'The API token is not set: pass apiToken or set PROBARA_API_TOKEN';
/** What a pull request that is not known to come from a fork needs. */
const NOT_A_FORK = {
  own: 'This pull request is not from a fork, so the job can have the secret',
  unknown:
    'GITHUB_EVENT_PATH does not say whether this pull request is from a fork, whose job needs no API token',
} as const;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 4;
const DEFAULT_ATTACHMENT_CONCURRENCY = 2;
/** The most results whose attachments a reporter uploads at the same time. */
const MAX_ATTACHMENT_CONCURRENCY = 8;
const TRUE_VALUES: ReadonlySet<string> = new Set(['true', '1', 'yes', 'on']);
const FALSE_VALUES: ReadonlySet<string> = new Set(['false', '0', 'no', 'off']);
/** The fields of a new run that belong to one project: never sent to another project's run. */
/**
 * The fields of a new run that belong to the configured project: the ULIDs, and the planning
 * entities by name (a milestone, plan or configuration is defined per project, and an unknown name
 * would refuse every result of another project's report).
 */
const PROJECT_RUN_FIELDS = [
  'environmentId',
  'milestoneId',
  'milestone',
  'plan',
  'configurationUlids',
  'configurations',
] as const;
/** A project code: a capital letter, then capitals or digits. */
const PROJECT_CODE = /^[A-Z][A-Z0-9]*$/;
const PROJECT_CODE_FORMAT = '(capital letters and digits, such as WEB)';
const NOT_A_PROJECT_CODE = `holds a value that is not a project code ${PROJECT_CODE_FORMAT}`;
const NEW_RUN_FIELDS = [
  ['name', 'PROBARA_RUN_NAME'],
  ['description', 'PROBARA_RUN_DESCRIPTION'],
  ['environmentId', 'PROBARA_ENVIRONMENT_ID'],
  ['environment', 'PROBARA_ENVIRONMENT'],
  ['milestoneId', 'PROBARA_MILESTONE_ID'],
  ['milestone', 'PROBARA_MILESTONE'],
  ['plan', 'PROBARA_PLAN'],
  ['configurationUlids', 'PROBARA_CONFIGURATION_ULIDS'],
  ['configurations', 'PROBARA_CONFIGURATIONS'],
  ['tags', 'PROBARA_RUN_TAGS'],
] as const;
/**
 * The fields of a new run every project's new run takes: the environment by name is found or
 * created in each project.
 */
const SHARED_RUN_FIELDS: readonly string[] = ['name', 'description', 'environment', 'tags'];

/** A setting and where it came from, the name messages use. Values are never echoed. */
interface Setting<T> {
  value: T;
  label: string;
}

function listOf(text: string): string[] {
  return text.split(',');
}

function joinNames(names: readonly string[]): string {
  return names.length === 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}

function defaultRunName(now: Date): string {
  const iso = now.toISOString();
  return `Automated run ${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function isHttpBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

function freeze<T extends object>(value: T): Readonly<T> {
  for (const nested of Object.values(value)) {
    if (typeof nested === 'object' && nested !== null) freeze(nested as object);
  }
  return Object.freeze(value);
}

type BooleanSetting = Setting<boolean | undefined> | { problem: string };

function booleanSetting(
  option: unknown,
  label: string,
  variable: string,
  read: (variable: string) => string | undefined,
): BooleanSetting {
  if (typeof option === 'boolean') return { value: option, label };
  if (option !== undefined) return { problem: `${label} must be true or false` };
  const fromEnv = read(variable)?.toLowerCase();
  if (fromEnv === undefined) return { value: undefined, label: variable };
  if (TRUE_VALUES.has(fromEnv)) return { value: true, label: variable };
  if (FALSE_VALUES.has(fromEnv)) return { value: false, label: variable };
  return { problem: `${variable} must be true or false` };
}

/** A boolean setting of an adapter: its value, or the problem that makes it unusable. */
export interface BooleanSettingResolution {
  /** `undefined` when neither the option nor the variable is set: the adapter's default applies. */
  value?: boolean;
  /** Names the option or the variable at fault, never its value. */
  problem?: string;
}

/**
 * Resolves a boolean setting an adapter adds to core's, with core's rules: the option (it must be a
 * boolean), else its variable (`true/1/yes/on`, `false/0/no/off`, in any case, trimmed; blank is
 * unset). A value of the wrong type is a problem: pass it to `createReporter` as
 * `adapterProblems`, so it turns reporting off like a problem of core's own.
 */
export function resolveBooleanSetting(
  option: unknown,
  label: string,
  variable: string,
  env: Env = process.env,
): BooleanSettingResolution {
  const setting = booleanSetting(option, label, variable, envReader(env));
  if ('problem' in setting) return { problem: setting.problem };
  return setting.value === undefined ? {} : { value: setting.value };
}

/** A text setting of an adapter: its value, or the problem that makes it unusable. */
export interface TextSettingResolution {
  /** Trimmed; `undefined` when neither the option nor the variable is set. */
  value?: string;
  /** Names the option at fault, never its value. */
  problem?: string;
}

/**
 * Resolves a text setting an adapter adds to core's, with core's rules: the option (it must be a
 * string), else its variable, trimmed, blank as unset. An option of another type is a problem to
 * pass to `createReporter` as `adapterProblems`.
 */
export function resolveTextSetting(
  option: unknown,
  label: string,
  variable: string,
  env: Env = process.env,
): TextSettingResolution {
  if (option !== undefined && typeof option !== 'string') {
    return { problem: `${label} must be a string` };
  }
  const given = option?.trim() ?? '';
  const value = given !== '' ? given : envReader(env)(variable);
  return value === undefined ? {} : { value };
}

/** A URL template setting of an adapter: its value, or the problem that makes it unusable. */
export interface UrlTemplateSettingResolution {
  /** Trimmed; `undefined` when neither the option nor the variable is set. */
  value?: string;
  /** Names the option or the variable at fault, never its value. */
  problem?: string;
}

/**
 * Resolves the issue URL template of an adapter that has `probara.issue()`, such as
 * `issueUrlTemplate`: the option (a string), else its variable, trimmed, blank as unset. It must be
 * an absolute `http(s)` URL with `%s` where the URL-encoded issue id goes
 * (`https://jira.example.com/browse/%s`); anything else is a problem to pass to `createReporter` as
 * `adapterProblems`, like a problem of core's own. Hand the value to `metadataResultFields`.
 */
export function resolveUrlTemplateSetting(
  option: unknown,
  label: string,
  variable: string,
  env: Env = process.env,
): UrlTemplateSettingResolution {
  if (option !== undefined && typeof option !== 'string') {
    return { problem: `${label} must be a string` };
  }
  const given = option?.trim() ?? '';
  const setting =
    given !== '' ? { value: given, label } : { value: envReader(env)(variable), label: variable };
  if (setting.value === undefined) return {};
  if (isIssueUrlTemplate(setting.value)) return { value: setting.value };
  return { problem: `${setting.label} must be an http(s) URL with %s where the issue id goes` };
}

/** Collects settings from options and the environment, and the problems and warnings they raise. */
class Settings {
  readonly problems: string[] = [];
  readonly warnings: string[] = [];
  /**
   * Labels of options rejected for their type or format: a problem was already reported for them.
   */
  readonly invalid = new Set<string>();
  /** The trimmed value of a variable, `undefined` when unset or blank. */
  readonly read: (variable: string) => string | undefined;

  constructor(env: Env) {
    this.read = envReader(env);
  }

  /** A trimmed string option, else its variable; blank values count as unset. */
  string(option: unknown, label: string, variable: string): Setting<string> | undefined {
    if (option !== undefined && typeof option !== 'string') {
      this.problems.push(`${label} must be a string`);
      this.invalid.add(label);
      return undefined;
    }
    const trimmed = option?.trim();
    if (trimmed !== undefined && trimmed !== '') return { value: trimmed, label };
    const fromEnv = this.read(variable);
    return fromEnv === undefined ? undefined : { value: fromEnv, label: variable };
  }

  /** An option without a variable that must be a string when set (checked at runtime). */
  optionalString(option: unknown, label: string): string | undefined {
    if (option === undefined || typeof option === 'string') return option;
    this.problems.push(`${label} must be a string`);
    return undefined;
  }

  /** A list option (checked at runtime: adapters may pass anything), else its comma-separated variable. */
  list(option: unknown, label: string, variable: string): Setting<readonly string[]> | undefined {
    if (option !== undefined) {
      if (Array.isArray(option) && option.every((item) => typeof item === 'string')) {
        return { value: option, label };
      }
      this.problems.push(`${label} must be a list of strings`);
      return undefined;
    }
    const fromEnv = this.read(variable);
    return fromEnv === undefined ? undefined : { value: listOf(fromEnv), label: variable };
  }

  /** A boolean option (checked at runtime: adapters may pass anything), else its variable. */
  boolean(option: unknown, label: string, variable: string): Setting<boolean> | undefined {
    const setting = booleanSetting(option, label, variable, this.read);
    if ('problem' in setting) {
      this.problems.push(setting.problem);
      return undefined;
    }
    return setting.value === undefined ? undefined : { value: setting.value, label: setting.label };
  }

  /**
   * A reference by name (an environment, a milestone, a plan): a single-line string option, else
   * its variable; one over `max` characters is a problem (a cut name would name another one).
   */
  reference(
    option: unknown,
    label: string,
    variable: string,
    max: number,
  ): Setting<string> | undefined {
    const setting = this.string(option, label, variable);
    if (setting === undefined) return undefined;
    const value = toSingleLine(setting.value);
    if (value.length <= max) return { value, label: setting.label };
    this.problems.push(`${setting.label} is longer than ${max} characters`);
    return undefined;
  }

  ulid(setting: Setting<string> | undefined): string | undefined {
    if (setting === undefined) return undefined;
    const ulid = setting.value.trim().toUpperCase();
    if (ULID_PATTERN.test(ulid)) return ulid;
    this.problems.push(`${setting.label} is not a ULID`);
    return undefined;
  }

  number(
    option: number | undefined,
    label: string,
    fallback: number,
    isValid: (value: number) => boolean,
    rule: string,
  ): number {
    if (option === undefined) return fallback;
    if (isValid(option)) return option;
    this.problems.push(`${label} must be ${rule}`);
    return fallback;
  }
}

function resolveNewRun(
  settings: Settings,
  run: ProbaraRunOptions,
  defaultName: () => string,
): Exclude<ResolvedRun, { ulid: string }> {
  const nameSetting = settings.string(run.name, 'run.name', 'PROBARA_RUN_NAME');
  let name = toSingleLine(nameSetting?.value ?? '');
  if (name.length > MAX_RUN_NAME_LENGTH) {
    settings.warnings.push(`Truncated the run name to ${MAX_RUN_NAME_LENGTH} characters`);
  }
  name = truncate(name === '' ? toSingleLine(defaultName()) : name, MAX_RUN_NAME_LENGTH);

  const descriptionSetting = settings.string(
    run.description,
    'run.description',
    'PROBARA_RUN_DESCRIPTION',
  );
  const fullDescription = toMultiline(descriptionSetting?.value ?? '').trim();
  if (fullDescription.length > MAX_RUN_DESCRIPTION_LENGTH) {
    settings.warnings.push(
      `Truncated the run description to ${MAX_RUN_DESCRIPTION_LENGTH} characters`,
    );
  }
  const description = truncate(fullDescription, MAX_RUN_DESCRIPTION_LENGTH);

  const environmentIdSetting = settings.string(
    run.environmentId,
    'run.environmentId',
    'PROBARA_ENVIRONMENT_ID',
  );
  const environmentId = settings.ulid(environmentIdSetting);
  const environment = settings.reference(
    run.environment,
    'run.environment',
    'PROBARA_ENVIRONMENT',
    MAX_ENVIRONMENT_NAME_LENGTH,
  );
  const milestoneIdSetting = settings.string(
    run.milestoneId,
    'run.milestoneId',
    'PROBARA_MILESTONE_ID',
  );
  const milestoneId = settings.ulid(milestoneIdSetting);
  const milestone = settings.reference(
    run.milestone,
    'run.milestone',
    'PROBARA_MILESTONE',
    MAX_MILESTONE_REFERENCE_LENGTH,
  );
  const plan = settings.reference(run.plan, 'run.plan', 'PROBARA_PLAN', MAX_PLAN_REFERENCE_LENGTH);

  const configurations = settings.list(
    run.configurationUlids,
    'run.configurationUlids',
    'PROBARA_CONFIGURATION_ULIDS',
  );
  const configurationUlids = [
    ...new Set(
      (configurations?.value ?? [])
        .map((ulid) => ulid.trim().toUpperCase())
        .filter((ulid) => ulid !== ''),
    ),
  ];
  if (configurations !== undefined) {
    if (configurationUlids.some((ulid) => !ULID_PATTERN.test(ulid))) {
      settings.problems.push(`${configurations.label} holds a value that is not a ULID`);
    } else if (configurationUlids.length > MAX_CONFIGURATION_ULIDS) {
      settings.problems.push(
        `${configurations.label} holds more than ${MAX_CONFIGURATION_ULIDS} ULIDs`,
      );
    }
  }

  const configurationNames = resolveConfigurations(settings, run.configurations);

  // A run takes one form of each reference: the server refuses both.
  const forms = [
    [environmentIdSetting, environment, 'environment'],
    [milestoneIdSetting, milestone, 'milestone'],
    [
      configurationUlids.length > 0 ? configurations : undefined,
      configurationNames,
      'configurations',
    ],
  ] as const;
  for (const [byUlid, byName, what] of forms) {
    if (byUlid !== undefined && byName !== undefined && byName.value.length > 0) {
      settings.problems.push(
        `${byUlid.label} and ${byName.label} both name the ${what} of the run: set one of them`,
      );
    }
  }

  const tagSetting = settings.list(run.tags, 'run.tags', 'PROBARA_RUN_TAGS');
  const tags = [
    ...new Set(
      (tagSetting?.value ?? [])
        .map((tag) => truncate(toSingleLine(tag), MAX_TAG_LENGTH))
        .filter((tag) => tag !== ''),
    ),
  ];
  if (tags.length > MAX_TAGS) {
    settings.warnings.push(
      `Dropped ${tags.length - MAX_TAGS} run tags beyond the limit of ${MAX_TAGS}`,
    );
    tags.length = MAX_TAGS;
  }

  return {
    name,
    ...(description === '' ? {} : { description }),
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(environment === undefined ? {} : { environment: environment.value }),
    ...(milestoneId === undefined ? {} : { milestoneId }),
    ...(milestone === undefined ? {} : { milestone: milestone.value }),
    ...(plan === undefined ? {} : { plan: plan.value }),
    configurationUlids,
    ...(configurationNames === undefined || configurationNames.value.length === 0
      ? {}
      : { configurations: configurationNames.value }),
    tags,
  };
}

/**
 * The configurations of a new run by name: the option (a list of `{ group, name }`), else
 * `PROBARA_CONFIGURATIONS` (`Browser=Chrome,OS=Linux`, split at the first `=`). Trimmed, the same
 * pair once, each group once, at most {@link MAX_CONFIGURATIONS}.
 */
function resolveConfigurations(
  settings: Settings,
  option: unknown,
): Setting<RunConfiguration[]> | undefined {
  let label = 'run.configurations';
  let pairs: RunConfiguration[];
  if (option !== undefined) {
    const valid =
      Array.isArray(option) &&
      option.every(
        (item: unknown) =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as RunConfiguration).group === 'string' &&
          typeof (item as RunConfiguration).name === 'string',
      );
    if (!valid) {
      settings.problems.push(`${label} must be a list of { group, name } pairs of strings`);
      return undefined;
    }
    pairs = (option as RunConfiguration[]).map(({ group, name }) => ({ group, name }));
  } else {
    label = 'PROBARA_CONFIGURATIONS';
    const text = settings.read(label);
    if (text === undefined) return undefined;
    pairs = [];
    for (const entry of listOf(text)) {
      if (entry.trim() === '') continue;
      const separator = entry.indexOf('=');
      if (separator === -1) {
        settings.problems.push(`${label} must be a comma-separated list of <group>=<name>`);
        return undefined;
      }
      pairs.push({ group: entry.slice(0, separator), name: entry.slice(separator + 1) });
    }
  }
  const configurations: RunConfiguration[] = [];
  for (const pair of pairs) {
    const group = toSingleLine(pair.group);
    const name = toSingleLine(pair.name);
    if (group === '' || name === '') {
      settings.problems.push(`${label} holds a configuration without a group or a name`);
      return undefined;
    }
    if (
      group.length > MAX_CONFIGURATION_NAME_LENGTH ||
      name.length > MAX_CONFIGURATION_NAME_LENGTH
    ) {
      settings.problems.push(
        `${label} holds a name longer than ${MAX_CONFIGURATION_NAME_LENGTH} characters`,
      );
      return undefined;
    }
    const same = configurations.find((configuration) => configuration.group === group);
    if (same?.name === name) continue;
    if (same !== undefined) {
      settings.problems.push(`${label} names the group ${group} twice`);
      return undefined;
    }
    configurations.push({ group, name });
  }
  if (configurations.length > MAX_CONFIGURATIONS) {
    settings.problems.push(`${label} holds more than ${MAX_CONFIGURATIONS} configurations`);
    return undefined;
  }
  return { value: configurations, label };
}

/**
 * The new run of another project: the fields of the configured project's new run that apply in any
 * project (the name, description, environment by name and tags), without its project fields.
 */
function sharedRunOf(run: Exclude<ResolvedRun, { ulid: string }> | undefined): ResolvedRun {
  if (run === undefined) return { name: '', configurationUlids: [], tags: [] };
  return {
    name: run.name,
    ...(run.description === undefined ? {} : { description: run.description }),
    ...(run.environment === undefined ? {} : { environment: run.environment }),
    configurationUlids: [],
    tags: run.tags,
  };
}

/** The project code of `projectId`; `undefined` when unset or not a project code (a problem). */
function resolveProjectId(settings: Settings, option: unknown): Setting<string> | undefined {
  const setting = settings.string(option, 'projectId', 'PROBARA_PROJECT');
  if (setting === undefined || PROJECT_CODE.test(setting.value)) return setting;
  settings.problems.push(`${setting.label} is not a project code ${PROJECT_CODE_FORMAT}`);
  settings.invalid.add('projectId');
  return undefined;
}

/** The other project codes of `projects`: trimmed, non-blank, once each, without `projectId`. */
function resolveProjectCodes(
  settings: Settings,
  option: unknown,
  projectId: string | undefined,
): string[] {
  const setting = settings.list(option, 'projects', 'PROBARA_PROJECTS');
  if (setting === undefined) return [];
  const codes = [
    ...new Set(setting.value.map((code) => code.trim()).filter((code) => code !== '')),
  ];
  if (!codes.every((code) => PROJECT_CODE.test(code))) {
    settings.problems.push(`${setting.label} ${NOT_A_PROJECT_CODE}`);
    return [];
  }
  return codes.filter((code) => code !== projectId);
}

/** `closeRuns` by project code; empty when unset or malformed (a problem). */
function resolveCloseRuns(settings: Settings, option: unknown): Map<string, boolean> {
  const closes = new Map<string, boolean>();
  if (option === undefined) return closes;
  const valid =
    typeof option === 'object' &&
    option !== null &&
    !Array.isArray(option) &&
    Object.values(option).every((close) => typeof close === 'boolean');
  if (!valid) {
    settings.problems.push('closeRuns must map project codes to true or false');
    return closes;
  }
  for (const [code, close] of Object.entries(option as Record<string, boolean>)) {
    closes.set(code.trim(), close);
  }
  return closes;
}

/** The runs of `run.ulids` (else `PROBARA_RUN_ULIDS`) by project code, and where they came from. */
function resolveRunUlids(settings: Settings, option: unknown): Setting<Map<string, string>> {
  const runs = new Map<string, string>();
  let label = 'run.ulids';
  let entries: [string, unknown][];
  if (option !== undefined) {
    if (typeof option !== 'object' || option === null || Array.isArray(option)) {
      settings.problems.push(`${label} must map project codes to run ULIDs`);
      return { value: runs, label };
    }
    entries = Object.entries(option);
  } else {
    label = 'PROBARA_RUN_ULIDS';
    const text = settings.read(label);
    if (text === undefined) return { value: runs, label };
    entries = [];
    for (const entry of listOf(text)) {
      if (entry.trim() === '') continue;
      const [code, ulid, ...rest] = entry.split('=').map((part) => part.trim());
      if (code === undefined || code === '' || ulid === undefined || rest.length > 0) {
        settings.problems.push(`${label} must be a comma-separated list of <project>=<run ULID>`);
        return { value: runs, label };
      }
      if (entries.some(([seen]) => seen === code)) {
        settings.problems.push(`${label} names the run of a project twice`);
        return { value: runs, label };
      }
      entries.push([code, ulid]);
    }
  }
  if (!entries.every(([code]) => PROJECT_CODE.test(code.trim()))) {
    settings.problems.push(`${label} ${NOT_A_PROJECT_CODE}`);
    return { value: runs, label };
  }
  for (const [code, value] of entries) {
    const ulid = typeof value === 'string' ? value.trim().toUpperCase() : '';
    if (!ULID_PATTERN.test(ulid)) {
      settings.problems.push(`${label} holds a value that is not a ULID`);
      return { value: new Map(), label };
    }
    runs.set(code.trim(), ulid);
  }
  return { value: runs, label };
}

/** The fields of a source, each with the type of its value. */
const SOURCE_FIELDS: readonly (readonly [keyof CiSource, 'string' | 'number' | 'boolean'])[] = [
  ['branch', 'string'],
  ['commit', 'string'],
  ['buildUrl', 'string'],
  ['provider', 'string'],
  ['repository', 'string'],
  ['commitAuthor', 'string'],
  ['pullRequestNumber', 'number'],
  ['workflow', 'string'],
  ['ciRunId', 'string'],
  ['ciRunAttempt', 'number'],
  ['ciJob', 'string'],
  ['pullRequestUrl', 'string'],
  ['ciJobUrl', 'string'],
  ['shard', 'string'],
  ['machine', 'string'],
  ['ci', 'boolean'],
];

function resolveSource(
  settings: Settings,
  option: ProbaraOptions['source'],
  detected: CiSource,
): CiSource {
  if (option === false) return detected.ci === undefined ? {} : { ci: detected.ci };
  const merged: Record<string, unknown> = {};
  let isNamed = false;
  for (const [field, type] of SOURCE_FIELDS) {
    const explicit: unknown = option?.[field];
    if (explicit !== undefined && typeof explicit !== type) {
      // An adapter bug; the run is still reported, without this field (like any invalid one).
      settings.warnings.push(`Ignored source.${field}: it must be a ${type}`);
      continue;
    }
    // Like every other option, a blank explicit field counts as unset.
    const value = typeof explicit === 'string' && explicit.trim() === '' ? undefined : explicit;
    const chosen = value ?? detected[field];
    if (chosen !== undefined) merged[field] = chosen;
    // Naming the CI says there is one, as PROBARA_CI_PROVIDER does.
    if (field === 'provider' && value !== undefined) isNamed = true;
  }
  if (isNamed && option?.ci === undefined && settings.read('PROBARA_CI') === undefined) {
    merged.ci = true;
  }
  return sanitizeRunSource(merged, (message) => settings.warnings.push(message));
}

/** `source` as a run carries it, and what only the upload does. */
function splitSource(source: CiSource): { source: RunSource; upload: ResolvedUpload } {
  const { ci = false, pullRequestUrl, ciJobUrl, shard, machine, ...run } = source;
  return {
    source: run,
    upload: {
      ci,
      ...(pullRequestUrl === undefined ? {} : { pullRequestUrl }),
      ...(ciJobUrl === undefined ? {} : { jobUrl: ciJobUrl }),
      ...(shard === undefined ? {} : { shard }),
      ...(machine === undefined ? {} : { machine }),
    },
  };
}

function resolveVariant(settings: Settings, option: unknown): string | undefined {
  const setting = settings.string(option, 'variant', 'PROBARA_VARIANT');
  const variant = toSingleLine(setting?.value ?? '');
  if (variant.length <= MAX_VARIANT_LENGTH) return variant === '' ? undefined : variant;
  settings.problems.push(
    `${setting?.label ?? 'variant'} is longer than ${MAX_VARIANT_LENGTH} characters`,
  );
  return undefined;
}

const DRY_RUN = 'dry-run';

/** `quarantine`, else `PROBARA_QUARANTINE`: `true`, `false` or `dry-run`; on by default. */
function resolveQuarantine(settings: Settings, option: unknown): QuarantineMode {
  const fromEnv = settings.read('PROBARA_QUARANTINE')?.toLowerCase();
  if (option === DRY_RUN || (option === undefined && fromEnv === DRY_RUN)) return DRY_RUN;
  const allowed = "true, false or 'dry-run'";
  if (option !== undefined && typeof option !== 'boolean') {
    settings.problems.push(`quarantine must be ${allowed}`);
    return 'off';
  }
  if (option === undefined && fromEnv !== undefined) {
    if (!TRUE_VALUES.has(fromEnv) && !FALSE_VALUES.has(fromEnv)) {
      settings.problems.push(`PROBARA_QUARANTINE must be ${allowed}`);
      return 'off';
    }
    return TRUE_VALUES.has(fromEnv) ? 'on' : 'off';
  }
  return option === false ? 'off' : 'on';
}

/** The status rules of a configuration: `statusMapping`, then `statusFilter`. */
export interface StatusRules {
  /** By lowercase name, as `resolveConfig` gives it. */
  readonly statusMapping: StatusMapping;
  readonly statusFilter: readonly string[];
}

/**
 * The status a result is sent with, and whether `statusFilter` leaves it out: the one its test set,
 * else what `statusMapping` gives its native status, else its own status, else that status itself.
 * The reporter applies it to every result, then replaces a slug the organization does not have by
 * `status`; an adapter that prints what is sent can apply it too.
 */
export function applyStatusRules(
  status: ResultStatus,
  rules: StatusRules,
  { nativeStatus, ownStatus }: { nativeStatus?: string; ownStatus?: string } = {},
): { status: string; filtered: boolean } {
  const mappingOf = (name: string): string | undefined =>
    Object.hasOwn(rules.statusMapping, name) ? rules.statusMapping[name] : undefined;
  const native = typeof nativeStatus === 'string' ? nativeStatus.toLowerCase() : undefined;
  const sent =
    (isStatusSlug(ownStatus) ? ownStatus : undefined) ??
    (native === undefined || isResultStatus(native) ? undefined : mappingOf(native)) ??
    mappingOf(status) ??
    status;
  return { status: sent, filtered: rules.statusFilter.includes(sent) };
}

/** The mapping of `entries` by lowercase name, or why there is none. */
function statusMappingOf(
  entries: readonly (readonly [unknown, unknown])[],
): StatusMapping | 'invalid' | 'repeated' {
  const mapping: Record<string, string> = {};
  for (const [from, to] of entries) {
    const name = typeof from === 'string' ? from.toLowerCase() : from;
    if (!isStatusSlug(name) || !isStatusSlug(to)) return 'invalid';
    if (Object.hasOwn(mapping, name)) return 'repeated';
    mapping[name] = to;
  }
  return mapping;
}

/** Warns about a mapping that is probably misspelled: a result never has that status. */
function warnUnknownStatuses(settings: Settings, mapping: StatusMapping, label: string): void {
  if (Object.keys(mapping).every(isKnownStatusName)) return;
  settings.warnings.push(
    `${label} maps a status Probara does not know: use ${RESULT_STATUSES.join(', ')}, or a name your framework uses`,
  );
}

function resolveStatusMapping(settings: Settings, option: unknown): StatusMapping {
  if (option !== undefined) {
    const mapping =
      typeof option === 'object' && option !== null && !Array.isArray(option)
        ? statusMappingOf(Object.entries(option))
        : 'invalid';
    if (typeof mapping === 'object') {
      warnUnknownStatuses(settings, mapping, 'statusMapping');
      return mapping;
    }
    settings.problems.push(
      mapping === 'repeated'
        ? 'statusMapping maps a status twice'
        : "statusMapping must map statuses to the slugs of result statuses, such as { failed: 'known_issue' }",
    );
    return {};
  }
  const variable = 'PROBARA_STATUS_MAPPING';
  const text = settings.read(variable);
  if (text === undefined) return {};
  const entries = listOf(text)
    .filter((entry) => entry.trim() !== '')
    .map((entry): [unknown, unknown] => {
      const [from, to, ...rest] = entry.split('=').map((part) => part.trim().toLowerCase());
      return [from, rest.length === 0 ? to : undefined];
    });
  const mapping = statusMappingOf(entries);
  if (typeof mapping === 'object') {
    warnUnknownStatuses(settings, mapping, variable);
    return mapping;
  }
  settings.problems.push(
    mapping === 'repeated'
      ? `${variable} maps a status twice`
      : `${variable} must be a comma-separated list of <status>=<slug>, each slug one of a result status, such as failed=known_issue`,
  );
  return {};
}

function resolveStatusFilter(settings: Settings, option: unknown): string[] {
  if (option !== undefined) {
    if (Array.isArray(option) && option.every(isStatusSlug)) return [...new Set(option)];
    settings.problems.push(
      "statusFilter must be a list of slugs of result statuses, such as ['skipped', 'known_issue']",
    );
    return [];
  }
  const variable = 'PROBARA_STATUS_FILTER';
  const text = settings.read(variable);
  if (text === undefined) return [];
  const statuses = listOf(text)
    .map((status) => status.trim().toLowerCase())
    .filter((status) => status !== '');
  if (!statuses.every(isStatusSlug)) {
    settings.problems.push(
      `${variable} holds a value that is not the slug of a result status, such as skipped or known_issue`,
    );
    return [];
  }
  return [...new Set(statuses)];
}

/**
 * `assignFailedTo` (else `PROBARA_ASSIGN_FAILED_TO`, comma-separated): the emails trimmed, blank
 * ones left out, once each ignoring case. An email the server would refuse, or more than
 * {@link MAX_ASSIGN_FAILED_TO_EMAILS}, is a problem.
 */
function resolveAssignFailedTo(settings: Settings, option: unknown): string[] {
  const setting = settings.list(option, 'assignFailedTo', 'PROBARA_ASSIGN_FAILED_TO');
  if (setting === undefined) return [];
  const emails: string[] = [];
  const seen = new Set<string>();
  for (const raw of setting.value) {
    const email = raw.trim();
    if (email === '' || seen.has(email.toLowerCase())) continue;
    seen.add(email.toLowerCase());
    emails.push(email);
  }
  if (emails.some((email) => email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email))) {
    settings.problems.push(`${setting.label} holds a value that is not an email`);
    return [];
  }
  if (emails.length > MAX_ASSIGN_FAILED_TO_EMAILS) {
    settings.problems.push(
      `${setting.label} holds more than ${MAX_ASSIGN_FAILED_TO_EMAILS} emails`,
    );
    return [];
  }
  return emails;
}

/**
 * Resolves a reporter's settings: explicit options, then `PROBARA_*` variables, then defaults.
 *
 * Without a token and a project, reporting is `disabled` (a local run stays quiet); with only one
 * of them, or with an invalid value, the resolution lists `problems`. Messages name the option or
 * variable at fault and never echo a value, so the token cannot leak through them.
 */

export function resolveConfig(
  options: ProbaraOptions = {},
  env: Env = process.env,
  context: ResolveConfigContext = {},
): ConfigResolution {
  const settings = new Settings(env);
  const { problems, warnings } = settings;
  const sessionRuns = (options as { [SESSION_RUNS]?: unknown })[SESSION_RUNS] === true;
  const createdRun = (options as { [CREATED_RUN]?: unknown })[CREATED_RUN] === true;

  const enabled = settings.boolean(options.enabled, 'the enabled option', 'PROBARA_ENABLED');
  if (enabled?.value === false) {
    return {
      ok: false,
      disabled: true,
      cause: 'disabled',
      reason: `Probara reporting is disabled by ${enabled.label}`,
      warnings,
    };
  }

  const apiToken = settings.string(options.apiToken, 'apiToken', 'PROBARA_API_TOKEN');
  const projectId = resolveProjectId(settings, options.projectId);
  if (apiToken === undefined && projectId === undefined && problems.length === 0) {
    return {
      ok: false,
      disabled: true,
      cause: 'not_configured',
      reason:
        'Probara reporting is not configured: set PROBARA_API_TOKEN and PROBARA_PROJECT to enable it',
      warnings,
    };
  }
  if (projectId === undefined && !settings.invalid.has('projectId')) {
    problems.push('The project is not set: pass projectId or set PROBARA_PROJECT');
  }

  const baseUrlSetting = settings.string(options.baseUrl, 'baseUrl', 'PROBARA_BASE_URL');
  let baseUrl = DEFAULT_BASE_URL;
  if (baseUrlSetting !== undefined) {
    if (isHttpBaseUrl(baseUrlSetting.value)) baseUrl = baseUrlSetting.value.replace(/\/+$/, '');
    else
      problems.push(`${baseUrlSetting.label} must be an http(s) URL without a query or fragment`);
  }

  const githubToken =
    settings.string(options.githubToken, 'githubToken', 'PROBARA_GITHUB_TOKEN')?.value ??
    settings.read('GITHUB_TOKEN');
  let fork: ForkJob | undefined;
  if (apiToken === undefined && !settings.invalid.has('apiToken')) {
    const origin = context.forkReports === true ? pullRequestOrigin(env) : undefined;
    if (origin !== 'fork') {
      problems.push(
        origin === undefined ? TOKEN_MISSING : `${TOKEN_MISSING}. ${NOT_A_FORK[origin]}`,
      );
    } else {
      const job = forkJobOf(githubToken, env, baseUrl);
      if (typeof job === 'string') problems.push(`${TOKEN_MISSING}. Or ${job}`);
      else fork = job;
    }
  }

  const runOptions = options.run ?? {};
  const ulidSetting = settings.string(runOptions.ulid, 'run.ulid', 'PROBARA_RUN_ULID');
  const extraCodes = resolveProjectCodes(settings, options.projects, projectId?.value);
  const runUlids = resolveRunUlids(settings, runOptions.ulids);
  let mainUlid = ulidSetting === undefined ? undefined : (settings.ulid(ulidSetting) ?? '');
  const listedUlid = projectId === undefined ? undefined : runUlids.value.get(projectId.value);
  if (listedUlid !== undefined && ulidSetting !== undefined) {
    if (mainUlid !== '' && mainUlid !== listedUlid) {
      problems.push(
        `${ulidSetting.label} and ${runUlids.label} name different runs of ${projectId?.value ?? ''}`,
      );
    }
  } else if (listedUlid !== undefined) {
    mainUlid = listedUlid;
  }
  for (const code of runUlids.value.keys()) {
    if (code !== projectId?.value && !extraCodes.includes(code)) {
      warnings.push(
        `Ignored the run of ${code} in ${runUlids.label}: ${code} is not the project nor one of projects`,
      );
    }
  }
  const creating = extraCodes.filter((code) => !runUlids.value.has(code));
  // The runs of a session's earlier reports: a project without one yet is no shard of a shared run.
  if (mainUlid !== undefined && creating.length > 0 && !sessionRuns && !createdRun) {
    const reusedBy = ulidSetting?.label ?? runUlids.label;
    warnings.push(
      `The run of ${projectId?.value ?? ''} is reused (${reusedBy}), but ${joinNames(creating)} ${creating.length === 1 ? 'has' : 'have'} no run in run.ulids: each reporter creates its own run there. For shards that share runs, create one per project (probara run create --project <code>) and pass them in run.ulids (PROBARA_RUN_ULIDS)`,
    );
  }

  const ci = detectCiContext(env);
  const defaultName = () =>
    ci.buildName ?? defaultRunName(context.now === undefined ? new Date() : context.now());
  const newRun =
    mainUlid === undefined || creating.length > 0
      ? resolveNewRun(settings, runOptions, defaultName)
      : undefined;
  let run: ResolvedRun;
  if (mainUlid === undefined && newRun !== undefined) {
    run = newRun;
    const projectFields = PROJECT_RUN_FIELDS.filter((field) => {
      const value = newRun[field];
      return Array.isArray(value) ? value.length > 0 : value !== undefined;
    });
    if (creating.length > 0 && projectFields.length > 0) {
      warnings.push(
        `Sent ${joinNames(projectFields)} with the run of ${projectId?.value ?? ''} only: they belong to one project. Create the runs of ${joinNames(creating)} with their own (probara run create --project <code>) and pass them in run.ulids`,
      );
    }
  } else {
    run = { ulid: mainUlid ?? '' };
    // The name, description, environment and tags still describe the new runs of other projects.
    const usedElsewhere: readonly string[] = creating.length > 0 ? SHARED_RUN_FIELDS : [];
    const ignored = NEW_RUN_FIELDS.filter(
      ([field, variable]) =>
        !usedElsewhere.includes(field) &&
        (runOptions[field] !== undefined || settings.read(variable) !== undefined),
    ).map(([field]) => field);
    // A session's own run was created with them, by its first report.
    if (ignored.length > 0 && !sessionRuns && !createdRun) {
      warnings.push(`Ignored ${joinNames(ignored)}: a reused run (run.ulid) keeps its own`);
    }
  }

  const { source, upload } = splitSource(resolveSource(settings, options.source, ci.source));
  const variant = resolveVariant(settings, options.variant);
  const codeowners = settings.string(options.codeowners, 'codeowners', 'PROBARA_CODEOWNERS');
  const quarantine = resolveQuarantine(settings, options.quarantine);
  const repeatNewTests =
    settings.boolean(options.repeatNewTests, 'repeatNewTests', 'PROBARA_REPEAT_NEW_TESTS')?.value ??
    true;
  const createMissingCases =
    settings.boolean(
      options.createMissingCases,
      'createMissingCases',
      'PROBARA_CREATE_MISSING_CASES',
    )?.value ?? true;
  const suiteUlid = settings.ulid(
    settings.string(options.suiteUlid, 'suiteUlid', 'PROBARA_SUITE_ULID'),
  );
  const closeRunSetting = settings.boolean(options.closeRun, 'closeRun', 'PROBARA_CLOSE_RUN');
  const closeRuns = resolveCloseRuns(settings, options.closeRuns);
  const closeRun =
    closeRunSetting?.value ??
    (projectId === undefined ? undefined : closeRuns.get(projectId.value)) ??
    (mainUlid === undefined || createdRun);
  const projects: ResolvedProject[] = extraCodes.map((code) => {
    const ulid = runUlids.value.get(code);
    return {
      projectId: code,
      run: ulid !== undefined ? { ulid } : sharedRunOf(newRun),
      closeRun: closeRunSetting?.value ?? closeRuns.get(code) ?? ulid === undefined,
    };
  });
  const debug = settings.boolean(options.debug, 'debug', 'PROBARA_DEBUG')?.value ?? false;
  const uploadAttachments =
    settings.boolean(options.uploadAttachments, 'uploadAttachments', 'PROBARA_UPLOAD_ATTACHMENTS')
      ?.value ?? true;
  const rootDir = settings.optionalString(options.rootDir, 'rootDir');
  const resultsFile = settings.string(options.resultsFile, 'resultsFile', 'PROBARA_RESULTS_FILE');
  const clientName = settings.optionalString(options.clientName, 'clientName');

  const chunkSize = settings.number(
    options.chunkSize,
    'chunkSize',
    MAX_RESULTS_PER_REPORT,
    (value) => Number.isInteger(value) && value >= 1 && value <= MAX_RESULTS_PER_REPORT,
    `an integer from 1 to ${MAX_RESULTS_PER_REPORT}`,
  );
  const timeoutMs = settings.number(
    options.timeoutMs,
    'timeoutMs',
    DEFAULT_TIMEOUT_MS,
    (value) => Number.isInteger(value) && value >= 1 && value <= MAX_TIMEOUT_MS,
    `an integer from 1 to ${MAX_TIMEOUT_MS}`,
  );
  const maxRetries = settings.number(
    options.maxRetries,
    'maxRetries',
    DEFAULT_MAX_RETRIES,
    (value) => Number.isInteger(value) && value >= 0 && value <= MAX_RETRIES,
    `an integer from 0 to ${MAX_RETRIES}`,
  );
  const attachmentConcurrency = settings.number(
    options.attachmentConcurrency,
    'attachmentConcurrency',
    DEFAULT_ATTACHMENT_CONCURRENCY,
    (value) => Number.isInteger(value) && value >= 1 && value <= MAX_ATTACHMENT_CONCURRENCY,
    `an integer from 1 to ${MAX_ATTACHMENT_CONCURRENCY}`,
  );

  const statusMapping = resolveStatusMapping(settings, options.statusMapping);
  const statusFilter = resolveStatusFilter(settings, options.statusFilter);
  const assignFailedTo = resolveAssignFailedTo(settings, options.assignFailedTo);

  if (problems.length > 0 || projectId === undefined) {
    return { ok: false, disabled: false, problems, warnings };
  }

  const clientNameLine = clientName === undefined ? '' : toSingleLine(clientName);
  const config: ResolvedConfig = {
    apiToken: apiToken?.value ?? '',
    ...(fork === undefined ? {} : { fork }),
    projectId: projectId.value,
    baseUrl,
    run,
    source,
    sendSource: options.source !== false,
    upload: { ...upload, ...(variant === undefined ? {} : { variant }) },
    quarantine,
    repeatNewTests,
    ...(codeowners === undefined ? {} : { codeowners: codeowners.value }),
    createMissingCases,
    ...(suiteUlid === undefined ? {} : { suiteUlid }),
    closeRun,
    rootDir: resolve(rootDir ?? process.cwd()),
    debug,
    ...(clientNameLine === '' ? {} : { clientName: clientNameLine }),
    chunkSize,
    timeoutMs,
    maxRetries,
    // The credential of a fork cannot upload files.
    uploadAttachments: uploadAttachments && fork === undefined,
    attachmentConcurrency,
    statusMapping,
    statusFilter,
    projects,
    ...(resultsFile === undefined ? {} : { resultsFile: resolve(resultsFile.value) }),
    ...(assignFailedTo.length === 0 ? {} : { assignFailedTo }),
  };
  return { ok: true, config: freeze(config), warnings };
}

/**
 * The ULID of the run a reporter reports into, as `run`/`env` name it, before any check:
 * `run.ulid`, else `PROBARA_RUN_ULID`, trimmed and uppercased; blank when none is set. For an
 * adapter that reads the cases of that run (`runCasesOnly`).
 */
export function runUlidOf(
  run: Pick<ProbaraRunOptions, 'ulid'> | undefined,
  env: Env = process.env,
): string {
  const read = envReader(env);
  const given = (value: unknown) =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
  const ulid = given(run?.ulid) ?? read('PROBARA_RUN_ULID');
  return (ulid ?? '').toUpperCase();
}

/**
 * Marks the options {@link reuseRuns} gives: the runs they reuse are the session's own, so the
 * warnings about reusing some runs and creating others (advice for shards) do not apply.
 */
const SESSION_RUNS = Symbol('probara.sessionRuns');

/**
 * Marks the options {@link reportIntoCreatedRun} gives: the run they reuse was created for this very
 * report, so it is closed like a run the report creates, and its settings warn about nothing.
 */
const CREATED_RUN = Symbol('probara.createdRun');

/**
 * The options of a report into `ulid`, a run the adapter created from these very options before
 * its tests started (`createRun`): the report reuses it, closes it at the end unless `closeRun`
 * says otherwise, and warns neither that its settings are ignored nor that other projects create
 * their own runs.
 */
export function reportIntoCreatedRun<T extends ProbaraOptions>(options: T, ulid: string): T {
  return { ...options, run: { ...options.run, ulid }, [CREATED_RUN]: true };
}

/**
 * The options of a later report of a session whose earlier reports went into `runs` (run ULIDs by
 * project code), such as the re-runs of Jest's watch mode: those runs, and the runs the options
 * reuse, are reused (`run.ulids`); a project without one gets a new run as configured. Once every
 * project has a run, the settings of a new run (options and `PROBARA_*` variables) are left out, so
 * nothing warns that a reused run keeps its own: the session's first report used them. Nor does
 * anything warn about reusing the runs of some projects while creating the others (advice for
 * shards): the reused runs are the session's own. Options that do not resolve (reporting off, a
 * problem) are returned as they are.
 */
export function reuseRuns<T extends ProbaraOptions & { env?: Env | undefined }>(
  options: T,
  runs: Readonly<Record<string, string>>,
): T {
  const env = options.env ?? process.env;
  const resolution = resolveConfig(options, env, { forkReports: true });
  if (!resolution.ok) return options;
  const { config } = resolution;
  const ulids: Record<string, string> = {};
  if ('ulid' in config.run) ulids[config.projectId] = config.run.ulid;
  for (const project of config.projects) {
    if ('ulid' in project.run) ulids[project.projectId] = project.run.ulid;
  }
  Object.assign(ulids, runs);
  const codes = [config.projectId, ...config.projects.map((project) => project.projectId)];
  const everyProject = codes.every((code) => Object.hasOwn(ulids, code));
  const cleared = new Set<string>([
    'PROBARA_RUN_ULID',
    'PROBARA_RUN_ULIDS',
    ...(everyProject ? NEW_RUN_FIELDS.map(([, variable]) => variable) : []),
  ]);
  return {
    ...options,
    // An `undefined` option falls back to its variable, which is left out too.
    run: everyProject ? { ulids } : { ...options.run, ulid: undefined, ulids },
    env: Object.fromEntries(Object.entries(env).filter(([name]) => !cleared.has(name))),
    [SESSION_RUNS]: true,
  };
}
