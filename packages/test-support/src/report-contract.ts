/**
 * The request rules of the Probara API that the fake enforces, written after the server's own
 * schemas (cynch-tcms `packages/shared/src/api/reports.ts`, `result-details.ts`, `runs.ts`,
 * `test-cases.ts` and `schemas/trimmed-name-record.ts`): strict objects, the limits of every field,
 * the refinements the OpenAPI states in prose only, and the per-report totals. The fake answers 422
 * with the first issue, like the server refuses a whole request for one field.
 */

/** The slug of a result status; whether the organization has it is the fake's to say. */
const STATUS_SLUG = /^[a-z][a-z0-9_-]{0,39}$/;
const isStatusSlug = (status: unknown) => typeof status === 'string' && STATUS_SLUG.test(status);
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
// eslint-disable-next-line no-control-regex -- the class IS the set the server refuses in a key
const CONTROL = /[\u0000-\u001f\u007f]/;
const OFFSET_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Per-report totals (`REPORT_*_MAX_TOTAL`). */
export const REPORT_RESULT_STEPS_MAX_TOTAL = 10_000;
export const REPORT_CASE_STEPS_MAX_TOTAL = 10_000;
export const REPORT_CASE_TAGS_MAX_TOTAL = 1000;

/** The system fields a report's `case.fields` may name, besides custom field titles. */
export const SYSTEM_CASE_FIELDS: readonly string[] = [
  'priority',
  'severity',
  'type',
  'layer',
  'behavior',
  'status',
  'preconditions',
  'postconditions',
];

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Collects issues with the path of the field at fault. */
class Issues {
  readonly list: string[] = [];

  add(path: string, message: string): void {
    this.list.push(`${path}: ${message}`);
  }

  /** An object with only `keys`, else an issue. */
  strict(value: unknown, path: string, keys: readonly string[]): value is Json {
    if (!isObject(value)) {
      this.add(path, 'must be an object');
      return false;
    }
    const unknown = Object.keys(value).filter((key) => !keys.includes(key));
    if (unknown.length > 0) this.add(path, `unrecognized keys ${unknown.join(', ')}`);
    return unknown.length === 0;
  }

  /** A string of `min..max` code units, trimmed first when `trim`. */
  text(
    value: unknown,
    path: string,
    { min = 0, max, trim = false, nullable = false }: TextRule,
  ): void {
    if (value === undefined || (nullable && value === null)) return;
    if (typeof value !== 'string') {
      this.add(path, 'must be a string');
      return;
    }
    const text = trim ? value.trim() : value;
    if (text.length < min) this.add(path, `must have at least ${min} characters`);
    if (text.length > max) this.add(path, `must have at most ${max} characters`);
  }

  integer(value: unknown, path: string): void {
    if (value === undefined) return;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      this.add(path, 'must be an integer of 0 or more');
    }
  }

  array(value: unknown, path: string, max: number): value is unknown[] {
    if (!Array.isArray(value)) {
      this.add(path, 'must be a list');
      return false;
    }
    if (value.length > max) this.add(path, `must hold at most ${max} items`);
    return true;
  }
}

interface TextRule {
  min?: number;
  max: number;
  trim?: boolean;
  nullable?: boolean;
}

/**
 * A `name → value` record whose names are trimmed (result parameters, case fields): at most
 * `maxItems`, names 1..`nameMax` once trimmed, never `__proto__`, never two equal once trimmed
 * (and compared ignoring case when `caseInsensitive`), values strings of at most `valueMax`.
 */
function checkNamedRecord(
  issues: Issues,
  value: unknown,
  path: string,
  rule: {
    maxItems: number;
    nameMax: number;
    valueMax: number;
    trimValue: boolean;
    caseInsensitive: boolean;
  },
): void {
  if (value === undefined) return;
  if (!isObject(value)) {
    issues.add(path, 'must be an object');
    return;
  }
  if (Object.hasOwn(value, '__proto__')) issues.add(path, 'a name cannot be __proto__');
  const names = Object.keys(value);
  if (names.length > rule.maxItems) issues.add(path, `must hold at most ${rule.maxItems} names`);
  const seen = new Set<string>();
  for (const raw of names) {
    // Refused above: the server's record never sees that key.
    if (raw === '__proto__') continue;
    const name = raw.trim();
    if (name.length === 0 || name.length > rule.nameMax) {
      issues.add(`${path}.${raw}`, `a name has 1–${rule.nameMax} characters once trimmed`);
      continue;
    }
    if (name === '__proto__') issues.add(`${path}.${raw}`, 'a name cannot be __proto__');
    const key = rule.caseInsensitive ? name.toLowerCase() : name;
    if (seen.has(key)) issues.add(`${path}.${raw}`, 'repeats another name once trimmed');
    seen.add(key);
    issues.text(value[raw], `${path}.${raw}`, { max: rule.valueMax, trim: rule.trimValue });
  }
}

/**
 * The names of `parameters` that are reporter context: at most 20, each a key of `parameters`, none
 * repeated. A context value is shown on the result and never becomes a parameter of a new case.
 */
function checkContextNames(
  issues: Issues,
  value: unknown,
  path: string,
  parameters: unknown,
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    issues.add(path, 'must be a list of names');
    return;
  }
  if (value.length > 20) issues.add(path, 'must hold at most 20 names');
  const keys = isObject(parameters) ? Object.keys(parameters) : [];
  const seen = new Set<string>();
  for (const [index, name] of value.entries()) {
    if (typeof name !== 'string') {
      issues.add(`${path}[${index}]`, 'must be a string');
      continue;
    }
    if (seen.has(name)) {
      issues.add(`${path}.${name}`, 'repeats another name');
      continue;
    }
    seen.add(name);
    if (!keys.includes(name)) issues.add(`${path}.${name}`, 'must name a key of parameters');
  }
}

const STEP_KEYS = [
  'action',
  'status',
  'keyword',
  'durationMs',
  'error',
  'expected',
  'data',
  'steps',
];
/** The Gherkin keywords a result step may carry (the server's `StepKeywordSchema`). */
const STEP_KEYWORDS = new Set(['Given', 'When', 'Then', 'And', 'But', '*']);

/** Steps of a tree, every level counted. */
export function countSteps(steps: unknown): number {
  if (!Array.isArray(steps)) return 0;
  return steps.reduce<number>(
    (total, step) => total + 1 + (isObject(step) ? countSteps(step.steps) : 0),
    0,
  );
}

function checkSteps(issues: Issues, steps: unknown, path: string, level: number): void {
  if (!issues.array(steps, path, 200)) return;
  steps.forEach((step, index) => {
    const at = `${path}[${index}]`;
    // The deepest level has no `steps` key at all.
    const keys = level === 10 ? STEP_KEYS.filter((key) => key !== 'steps') : STEP_KEYS;
    if (!issues.strict(step, at, keys)) return;
    issues.text(step.action, `${at}.action`, { min: 1, max: 2000, trim: true });
    if (step.action === undefined) issues.add(`${at}.action`, 'is required');
    if (!isStatusSlug(step.status)) issues.add(`${at}.status`, 'is not a status');
    if (step.keyword !== undefined && !STEP_KEYWORDS.has(step.keyword as string)) {
      issues.add(`${at}.keyword`, 'is not a Gherkin keyword');
    }
    issues.integer(step.durationMs, `${at}.durationMs`);
    issues.text(step.error, `${at}.error`, { max: 4000 });
    issues.text(step.expected, `${at}.expected`, { max: 2000 });
    issues.text(step.data, `${at}.data`, { max: 2000 });
    if (step.steps !== undefined) checkSteps(issues, step.steps, `${at}.steps`, level + 1);
  });
}

function checkCase(issues: Issues, value: unknown, path: string): void {
  if (value === undefined) return;
  if (!issues.strict(value, path, ['description', 'tags', 'fields', 'steps'])) return;
  issues.text(value.description, `${path}.description`, { max: 4000, nullable: true });
  if (value.tags !== undefined && issues.array(value.tags, `${path}.tags`, 50)) {
    value.tags.forEach((tag, index) => {
      issues.text(tag, `${path}.tags[${index}]`, { min: 1, max: 80, trim: true });
    });
  }
  checkNamedRecord(issues, value.fields, `${path}.fields`, {
    maxItems: 50,
    nameMax: 200,
    valueMax: 4000,
    trimValue: false,
    caseInsensitive: true,
  });
  if (value.steps !== undefined && issues.array(value.steps, `${path}.steps`, 500)) {
    value.steps.forEach((step, index) => {
      const at = `${path}.steps[${index}]`;
      if (!issues.strict(step, at, ['action', 'expected', 'data'])) return;
      issues.text(step.action, `${at}.action`, { min: 1, max: 2000, trim: true });
      if (step.action === undefined) issues.add(`${at}.action`, 'is required');
      issues.text(step.expected, `${at}.expected`, { max: 2000, nullable: true });
      issues.text(step.data, `${at}.data`, { max: 2000, nullable: true });
    });
  }
}

/**
 * Whether `value` is an absolute `http:` or `https:` URL once trimmed, like `z.url` checks it: `//`
 * after the scheme included, which `new URL` alone does not require.
 */
function isHttpUrl(value: string): boolean {
  const url = value.trim();
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** `links` of an entry (`result-details.ts`): at most 20 `{ url, name? }`. */
function checkLinks(issues: Issues, links: unknown, path: string): void {
  if (links === undefined || !issues.array(links, path, 20)) return;
  links.forEach((link, index) => {
    const at = `${path}[${index}]`;
    if (!issues.strict(link, at, ['url', 'name'])) return;
    if (typeof link.url !== 'string') issues.add(`${at}.url`, 'is required');
    else if (!isHttpUrl(link.url)) issues.add(`${at}.url`, 'must be an absolute http or https URL');
    else issues.text(link.url, `${at}.url`, { max: 2048, trim: true });
    issues.text(link.name, `${at}.name`, { min: 1, max: 255, trim: true });
  });
}

const ENTRY_KEYS = [
  'caseDisplayId',
  'automationKey',
  'title',
  'suitePath',
  'status',
  'durationMs',
  'notes',
  'executedAt',
  'parameters',
  'contextParameters',
  'steps',
  'links',
  'case',
  'attempt',
  'error',
  'file',
  'output',
  'owners',
  'quarantined',
  'repeat',
];

const PROVIDER = /^[a-z_]+$/;
const VISIBLE_ASCII = /^[\x21-\x7E]{1,64}$/;

/** One line of 1..`max` characters once trimmed, without control characters. */
function checkLine(issues: Issues, value: unknown, path: string, max: number): void {
  if (value === undefined || value === null) return;
  issues.text(value, path, { min: 1, max, trim: true });
  if (typeof value === 'string' && /\p{Cc}/u.test(value.trim())) {
    issues.add(path, 'holds a control character');
  }
}

function checkFlag(issues: Issues, value: unknown, path: string): void {
  if (value !== undefined && typeof value !== 'boolean') issues.add(path, 'must be a boolean');
}

const UPLOAD_LINES: Readonly<Record<string, number>> = {
  client: 120,
  framework: 80,
  variant: 255,
  provider: 40,
  repository: 255,
  branch: 255,
  commit: 64,
  commitAuthor: 255,
  workflow: 255,
  job: 255,
  ciRunId: 64,
  shard: 80,
};
const UPLOAD_URLS = ['pullRequestUrl', 'jobUrl'];
const UPLOAD_NUMBERS: Readonly<Record<string, readonly [min: number, max: number]>> = {
  pullRequestNumber: [1, 2_147_483_647],
  ciRunAttempt: [1, 1_000_000],
  originalExitCode: [0, 255],
  exitCode: [0, 255],
};

/** `upload` of a report (`ReportUploadInputSchema`): strict. */
function checkUpload(issues: Issues, upload: unknown): void {
  if (upload === undefined) return;
  const keys = [
    'key',
    'ci',
    'startedAt',
    'finished',
    ...Object.keys(UPLOAD_LINES),
    ...UPLOAD_URLS,
    ...Object.keys(UPLOAD_NUMBERS),
  ];
  if (!issues.strict(upload, 'upload', keys)) return;
  if (typeof upload.key !== 'string' || !VISIBLE_ASCII.test(upload.key)) {
    issues.add('upload.key', 'must be 1 to 64 visible ASCII characters');
  }
  for (const [field, max] of Object.entries(UPLOAD_LINES)) {
    checkLine(issues, upload[field], `upload.${field}`, max);
  }
  for (const field of UPLOAD_URLS) {
    const url = upload[field];
    if (url !== undefined && (typeof url !== 'string' || !/^https?:\/\//.test(url))) {
      issues.add(`upload.${field}`, 'is not an http(s) URL');
    }
  }
  for (const [field, [min, max]] of Object.entries(UPLOAD_NUMBERS)) {
    const number = upload[field];
    if (number === undefined) continue;
    if (typeof number !== 'number' || !Number.isInteger(number) || number < min || number > max) {
      issues.add(`upload.${field}`, `must be an integer from ${min} to ${max}`);
    }
  }
  checkFlag(issues, upload.ci, 'upload.ci');
  checkFlag(issues, upload.finished, 'upload.finished');
  if (
    upload.startedAt !== undefined &&
    (typeof upload.startedAt !== 'string' || !OFFSET_DATE_TIME.test(upload.startedAt))
  ) {
    issues.add('upload.startedAt', 'is not a date-time with an offset');
  }
}

/** What an entry says for stability (`ReportExecutionShape`). */
function checkExecution(issues: Issues, entry: Json, path: string): void {
  const { attempt, error, file, output, owners, quarantined, repeat } = entry;
  // The server keeps the end of a longer one.
  if (output !== undefined && typeof output !== 'string') {
    issues.add(`${path}.output`, 'must be a string');
  }
  if (
    attempt !== undefined &&
    (typeof attempt !== 'number' || !Number.isInteger(attempt) || attempt < 1 || attempt > 1000)
  ) {
    issues.add(`${path}.attempt`, 'must be an integer from 1 to 1000');
  }
  if (
    error !== undefined &&
    issues.strict(error, `${path}.error`, ['message', 'type', 'timedOut'])
  ) {
    if (typeof error.message !== 'string') issues.add(`${path}.error.message`, 'must be a string');
    issues.text(error.message, `${path}.error.message`, { min: 1, max: 4000, trim: true });
    checkLine(issues, error.type, `${path}.error.type`, 200);
    checkFlag(issues, error.timedOut, `${path}.error.timedOut`);
  }
  checkLine(issues, file, `${path}.file`, 1000);
  if (owners !== undefined && issues.array(owners, `${path}.owners`, 20)) {
    owners.forEach((owner, index) => {
      checkLine(issues, owner, `${path}.owners[${index}]`, 255);
    });
  }
  checkFlag(issues, quarantined, `${path}.quarantined`);
  if (repeat !== undefined && repeat !== 'new_test') {
    issues.add(`${path}.repeat`, 'is not a reason to repeat a test');
  }
}

/** `source` of a run: strict, and a provider Probara names. */
function checkSource(issues: Issues, run: Json): void {
  const { source } = run;
  if (source === undefined) return;
  const keys = [
    'branch',
    'commit',
    'buildUrl',
    'provider',
    'repository',
    'commitAuthor',
    'pullRequestNumber',
    'workflow',
    'ciRunId',
    'ciRunAttempt',
    'ciJob',
  ];
  if (!issues.strict(source, 'run.source', keys)) return;
  const { provider } = source;
  if (provider !== undefined && (typeof provider !== 'string' || !PROVIDER.test(provider))) {
    issues.add('run.source.provider', 'is not a provider');
  }
}

function checkEntry(issues: Issues, entry: unknown, path: string): void {
  if (!issues.strict(entry, path, ENTRY_KEYS)) return;
  issues.text(entry.caseDisplayId, `${path}.caseDisplayId`, { min: 1, max: 64, trim: true });
  issues.text(entry.automationKey, `${path}.automationKey`, { min: 1, max: 1024, trim: true });
  if (typeof entry.automationKey === 'string' && CONTROL.test(entry.automationKey)) {
    issues.add(`${path}.automationKey`, 'holds a control character');
  }
  if (entry.caseDisplayId === undefined && entry.automationKey === undefined) {
    issues.add(path, 'needs a caseDisplayId or an automationKey');
  }
  issues.text(entry.title, `${path}.title`, { min: 1, max: 400, trim: true });
  if (entry.suitePath !== undefined && issues.array(entry.suitePath, `${path}.suitePath`, 10)) {
    entry.suitePath.forEach((level, index) => {
      issues.text(level, `${path}.suitePath[${index}]`, { min: 1, max: 255, trim: true });
    });
  }
  if (!isStatusSlug(entry.status)) issues.add(`${path}.status`, 'is not a status');
  checkExecution(issues, entry, path);
  issues.integer(entry.durationMs, `${path}.durationMs`);
  issues.text(entry.notes, `${path}.notes`, { max: 4000 });
  if (
    entry.executedAt !== undefined &&
    (typeof entry.executedAt !== 'string' || !OFFSET_DATE_TIME.test(entry.executedAt))
  ) {
    issues.add(`${path}.executedAt`, 'is not a date-time with an offset');
  }
  checkNamedRecord(issues, entry.parameters, `${path}.parameters`, {
    maxItems: 20,
    nameMax: 100,
    valueMax: 500,
    trimValue: true,
    caseInsensitive: false,
  });
  checkContextNames(issues, entry.contextParameters, `${path}.contextParameters`, entry.parameters);
  if (entry.steps !== undefined) {
    checkSteps(issues, entry.steps, `${path}.steps`, 1);
    if (countSteps(entry.steps) > 200) {
      issues.add(`${path}.steps`, 'each result carries at most 200 steps across all levels');
    }
  }
  checkLinks(issues, entry.links, `${path}.links`);
  checkCase(issues, entry.case, `${path}.case`);
}

const REFERENCE_FORMS = [
  ['environmentId', 'environment'],
  ['milestoneId', 'milestone'],
  ['planUlid', 'plan'],
  ['configurationUlids', 'configurations'],
] as const;

/** The fields a new run describes, on `POST /runs` and in a report's run-create shape. */
function checkNewRun(issues: Issues, run: Json, path: string): void {
  issues.text(run.name, `${path}.name`, { min: 1, max: 200, trim: true });
  issues.text(run.description, `${path}.description`, { max: 2000, nullable: true });
  for (const field of ['environmentId', 'milestoneId', 'planUlid']) {
    const value = run[field];
    if (value !== undefined && value !== null && (typeof value !== 'string' || !ULID.test(value))) {
      issues.add(`${path}.${field}`, 'is not a ULID');
    }
  }
  issues.text(run.environment, `${path}.environment`, { max: 80, nullable: true });
  issues.text(run.milestone, `${path}.milestone`, { min: 1, max: 255, trim: true });
  issues.text(run.plan, `${path}.plan`, { min: 1, max: 200, trim: true });
  if (run.configurationUlids !== undefined) {
    if (issues.array(run.configurationUlids, `${path}.configurationUlids`, 20)) {
      for (const ulid of run.configurationUlids) {
        if (typeof ulid !== 'string' || !ULID.test(ulid)) {
          issues.add(`${path}.configurationUlids`, 'holds a value that is not a ULID');
        }
      }
    }
  }
  if (run.configurations !== undefined) {
    if (issues.array(run.configurations, `${path}.configurations`, 20)) {
      const groups = new Set<string>();
      run.configurations.forEach((configuration, index) => {
        const at = `${path}.configurations[${index}]`;
        if (!issues.strict(configuration, at, ['group', 'name'])) return;
        issues.text(configuration.group, `${at}.group`, { min: 1, max: 120, trim: true });
        issues.text(configuration.name, `${at}.name`, { min: 1, max: 120, trim: true });
        const group = typeof configuration.group === 'string' ? configuration.group.trim() : '';
        if (groups.has(group)) issues.add(`${path}.configurations`, 'names a group twice');
        groups.add(group);
      });
    }
  }
  if (run.tags !== undefined && run.tags !== null && issues.array(run.tags, `${path}.tags`, 50)) {
    run.tags.forEach((tag, index) => {
      issues.text(tag, `${path}.tags[${index}]`, { min: 1, max: 80 });
    });
  }
  for (const [byUlid, byName] of REFERENCE_FORMS) {
    const given = (value: unknown) => value !== undefined && value !== null;
    if (given(run[byUlid]) && given(run[byName])) {
      issues.add(`${path}.${byName}`, `not together with ${byUlid}`);
    }
  }
}

const SOURCE = ['source'];
const REPORT_NEW_RUN_KEYS = [
  'name',
  'description',
  'environmentId',
  'environment',
  'milestoneId',
  'milestone',
  'plan',
  'configurationUlids',
  'configurations',
  'tags',
  ...SOURCE,
];

/** What the server takes for an email (`EmailSchema`): trimmed, 3..254, `x@y.z` without spaces. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isEmail(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const email = value.trim();
  return email.length >= 3 && email.length <= 254 && EMAIL.test(email);
}

/** `options` of a report (`ReportOptionsSchema`): strict, `assignFailedTo` 1..20 emails. */
function checkOptions(issues: Issues, options: unknown): void {
  if (options === undefined) return;
  const keys = ['createMissingCases', 'suiteUlid', 'close', 'assignFailedTo'];
  if (!issues.strict(options, 'options', keys)) return;
  for (const flag of ['createMissingCases', 'close']) {
    if (options[flag] !== undefined && typeof options[flag] !== 'boolean') {
      issues.add(`options.${flag}`, 'must be a boolean');
    }
  }
  const { suiteUlid, assignFailedTo } = options;
  if (suiteUlid !== undefined && (typeof suiteUlid !== 'string' || !ULID.test(suiteUlid))) {
    issues.add('options.suiteUlid', 'is not a ULID');
  }
  if (assignFailedTo === undefined) return;
  if (!issues.array(assignFailedTo, 'options.assignFailedTo', 20)) return;
  if (assignFailedTo.length === 0)
    issues.add('options.assignFailedTo', 'must hold at least 1 item');
  assignFailedTo.forEach((email, index) => {
    if (!isEmail(email)) issues.add(`options.assignFailedTo[${index}]`, 'is not an email');
  });
}

/** Why the server would refuse this report body (422), in order; none when it accepts it. */
export function reportIssues(body: unknown): string[] {
  const issues = new Issues();
  if (!isObject(body)) return ['body: must be an object'];
  const { run, results, options, upload } = body;
  issues.strict(body, 'body', ['run', 'results', 'options', 'upload']);
  checkUpload(issues, upload);
  if (isObject(run)) checkSource(issues, run);
  if (isObject(run) && 'ulid' in run) {
    issues.strict(run, 'run', ['ulid', ...SOURCE]);
  } else if (issues.strict(run, 'run', REPORT_NEW_RUN_KEYS)) {
    checkNewRun(issues, run, 'run');
  }
  if (issues.array(results, 'results', 500)) {
    // A report of no results closes its run (the final job of a GitHub Actions run), or says how
    // its upload ended.
    const closes = isObject(options) && options.close === true;
    if (results.length === 0 && !closes && upload === undefined)
      issues.add('results', 'must hold at least 1 item');
    results.forEach((entry, index) => {
      checkEntry(issues, entry, `results[${index}]`);
    });
    const entries = results.filter(isObject);
    const resultSteps = entries.reduce((total, entry) => total + countSteps(entry.steps), 0);
    const caseOf = (entry: Json) => (isObject(entry.case) ? entry.case : {});
    const lengthOf = (value: unknown) => (Array.isArray(value) ? value.length : 0);
    const caseSteps = entries.reduce((total, entry) => total + lengthOf(caseOf(entry).steps), 0);
    const caseTags = entries.reduce((total, entry) => total + lengthOf(caseOf(entry).tags), 0);
    if (resultSteps > REPORT_RESULT_STEPS_MAX_TOTAL) {
      issues.add(
        'results',
        `a report carries at most ${REPORT_RESULT_STEPS_MAX_TOTAL} result steps`,
      );
    }
    if (caseSteps > REPORT_CASE_STEPS_MAX_TOTAL) {
      issues.add('results', `a report carries at most ${REPORT_CASE_STEPS_MAX_TOTAL} case steps`);
    }
    if (caseTags > REPORT_CASE_TAGS_MAX_TOTAL) {
      issues.add(
        'results',
        `a report carries at most ${REPORT_CASE_TAGS_MAX_TOTAL} case tag names`,
      );
    }
  }
  checkOptions(issues, options);
  return issues.list;
}

/** Why the server would refuse this `POST /runs` body (422), besides its missing cases. */
export function createRunIssues(body: unknown): string[] {
  const issues = new Issues();
  if (!isObject(body)) return ['body: must be an object'];
  checkNewRun(issues, body, 'body');
  return issues.list;
}

/**
 * The warnings of a report whose entries create cases: each field of `case.fields` that is
 * neither a system field nor one of `customFields` (ignoring case) is skipped, like the server
 * skips a field it cannot resolve.
 */
export function caseFieldWarnings(fields: unknown, customFields: readonly string[]): string[] {
  if (!isObject(fields)) return [];
  const known = new Set([...SYSTEM_CASE_FIELDS, ...customFields].map((name) => name.toLowerCase()));
  return Object.keys(fields)
    .filter((name) => !known.has(name.trim().toLowerCase()))
    .map((name) => `Unknown field "${name.trim()}" was skipped`);
}
