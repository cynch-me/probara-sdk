/**
 * The options tables of `docs/configuration.md` are the reporter's real options: one row per option of
 * `ProbaraVitestOptions` (read from its types), with its type; each variable sets what its option sets; every `PROBARA_*`
 * variable the code reads has its row; and the literal defaults are the resolved ones.
 */
import { resolveConfig, type ConfigResolution } from '@probara/core';
import { read, tableAfter } from '@probara/test-support/docs/markdown';
import { describe, expect, it } from 'vitest';
import { resolveSetup, type ProbaraVitestOptions } from '../../src/options.js';
import { CONFIGURATION_PAGE } from './markdown.js';
import { realOptions, variablesInSource } from './options.js';

const NONE = '—';
/** Options the reporter sets itself: they are not the user's to set. */
const SET_BY_THE_REPORTER: Readonly<Record<string, string>> = {
  clientName: 'the reporter sends its own name and version in the User-Agent',
};
/** The settings only the Vitest reporter has, as `resolveSetup` returns them. */
const OWN_SETTINGS = [
  'keyIncludesFile',
  'captureOutput',
  'attachScreenshots',
  'issueUrlTemplate',
  'runCasesOnly',
  'snap',
  'snapUpload',
  'snapDefaults',
];
const ULID = '01J9Z3K4M5N6P7Q8R9S0T1V2W3';
const CREDENTIALS = { PROBARA_API_TOKEN: 'prb_docs_token', PROBARA_PROJECT: 'SHOP' };

/** The job of a pull request from a fork: GitHub gives it a token of its own, and no secret. */
const FORK_JOB = {
  PROBARA_API_TOKEN: '',
  GITHUB_ACTIONS: 'true',
  GITHUB_EVENT_NAME: 'pull_request',
  GITHUB_RUN_ID: '4242',
  GITHUB_TOKEN: 'ghs_job',
};

/** A cell as a reader sees it: without the backticks around code. */
function plain(cell: string): string {
  return cell.replace(/`/g, '').replace(/\\\|/g, '|').trim();
}

interface Row {
  option: string;
  variable: string;
  type: string;
  defaultValue: string;
}

function rowsAfter(marker: string): Row[] {
  return tableAfter(read(CONFIGURATION_PAGE), marker).map((cells) => ({
    option: plain(cells[0] ?? ''),
    variable: plain(cells[1] ?? ''),
    type: plain(cells[2] ?? ''),
    defaultValue: (cells[3] ?? '').trim(),
  }));
}

const options = realOptions();
const settings = options.filter(
  (option) => !option.runtime && SET_BY_THE_REPORTER[option.name] === undefined,
);
const runtime = options.filter((option) => option.runtime);
const rows = rowsAfter('options-table');
const runtimeRows = rowsAfter('runtime-options-table');

const silent = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** What the reporter makes of options and variables: core's configuration, and its own. */
function probe(options: ProbaraVitestOptions, env: Record<string, string>) {
  const setup = resolveSetup(
    { ...options, env, logger: silent },
    { rootDir: '/work/shop', sink: silent },
  );
  const resolution: ConfigResolution = resolveConfig(setup.core, env, { forkReports: true });
  const own = Object.fromEntries(
    OWN_SETTINGS.map((name) => [name, setup[name as keyof typeof setup]]),
  );
  return JSON.parse(
    JSON.stringify({ resolution, own, problems: setup.core.adapterProblems }),
  ) as unknown;
}

/** Each variable, a value of it, and the option value that means the same. */
const SAMPLES: Readonly<
  Record<
    string,
    { env: string; option: unknown; base?: ProbaraVitestOptions; job?: Record<string, string> }
  >
> = {
  PROBARA_ENABLED: { env: 'false', option: false },
  PROBARA_API_TOKEN: { env: 'prb_other_token', option: 'prb_other_token' },
  // Only read for the pull request of a fork, which has no API token.
  PROBARA_GITHUB_TOKEN: { env: 'ghs_other', option: 'ghs_other', job: FORK_JOB },
  PROBARA_CI: { env: 'true', option: true },
  PROBARA_CI_PROVIDER: { env: 'gitlab_ci', option: 'gitlab_ci' },
  PROBARA_REPOSITORY: { env: 'acme/shop', option: 'acme/shop' },
  PROBARA_COMMIT_AUTHOR: { env: 'ana', option: 'ana' },
  PROBARA_PULL_REQUEST_NUMBER: { env: '12', option: 12 },
  PROBARA_PULL_REQUEST_URL: {
    env: 'https://github.com/acme/shop/pull/12',
    option: 'https://github.com/acme/shop/pull/12',
  },
  PROBARA_WORKFLOW: { env: 'CI', option: 'CI' },
  PROBARA_CI_RUN_ID: { env: '4242', option: '4242' },
  PROBARA_CI_RUN_ATTEMPT: { env: '2', option: 2 },
  PROBARA_CI_JOB: { env: 'test', option: 'test' },
  PROBARA_CI_JOB_URL: { env: 'https://ci.example.com/j/1', option: 'https://ci.example.com/j/1' },
  PROBARA_SHARD: { env: '2/4', option: '2/4' },
  PROBARA_MACHINE: { env: 'runner-7', option: 'runner-7' },
  PROBARA_VARIANT: { env: 'linux', option: 'linux' },
  PROBARA_CODEOWNERS: { env: 'OWNERS', option: 'OWNERS' },
  PROBARA_QUARANTINE: { env: 'dry-run', option: 'dry-run' },
  PROBARA_REPEAT_NEW_TESTS: { env: 'false', option: false },
  PROBARA_PROJECT: { env: 'WEB', option: 'WEB' },
  PROBARA_BASE_URL: { env: 'https://probara.example.com', option: 'https://probara.example.com' },
  PROBARA_RUN_ULID: { env: ULID, option: ULID },
  PROBARA_RUN_NAME: { env: 'Nightly', option: 'Nightly' },
  PROBARA_RUN_DESCRIPTION: { env: 'Every night', option: 'Every night' },
  PROBARA_ENVIRONMENT: { env: 'staging', option: 'staging' },
  PROBARA_ENVIRONMENT_ID: { env: ULID, option: ULID },
  PROBARA_MILESTONE: { env: 'M-3', option: 'M-3' },
  PROBARA_MILESTONE_ID: { env: ULID, option: ULID },
  PROBARA_PLAN: { env: 'PLAN-2', option: 'PLAN-2' },
  PROBARA_CONFIGURATIONS: { env: 'OS=Linux', option: [{ group: 'OS', name: 'Linux' }] },
  PROBARA_CONFIGURATION_ULIDS: { env: ULID, option: [ULID] },
  PROBARA_RUN_TAGS: { env: 'nightly,smoke', option: ['nightly', 'smoke'] },
  PROBARA_RUN_ULIDS: { env: `WEB=${ULID}`, option: { WEB: ULID }, base: { projects: ['WEB'] } },
  PROBARA_PROJECTS: { env: 'WEB,API', option: ['WEB', 'API'] },
  PROBARA_BRANCH: { env: 'main', option: 'main' },
  PROBARA_COMMIT: { env: 'abc1234', option: 'abc1234' },
  PROBARA_BUILD_URL: { env: 'https://ci.example.com/1', option: 'https://ci.example.com/1' },
  PROBARA_CREATE_MISSING_CASES: { env: 'false', option: false },
  PROBARA_SUITE_ULID: { env: ULID, option: ULID },
  PROBARA_CLOSE_RUN: { env: 'false', option: false },
  PROBARA_UPLOAD_ATTACHMENTS: { env: 'false', option: false },
  PROBARA_KEY_INCLUDES_FILE: { env: 'false', option: false },
  PROBARA_CAPTURE_OUTPUT: { env: 'true', option: true },
  PROBARA_ATTACH_SCREENSHOTS: { env: 'false', option: false },
  PROBARA_ISSUE_URL_TEMPLATE: {
    env: 'https://jira.example.com/browse/%s',
    option: 'https://jira.example.com/browse/%s',
  },
  PROBARA_RUN_CASES_ONLY: { env: 'true', option: true },
  PROBARA_SNAP: { env: 'true', option: true },
  PROBARA_SNAP_BUILD_NAME: { env: 'mobile', option: 'mobile' },
  PROBARA_SNAP_NONCE: { env: 'nightly-7', option: 'nightly-7' },
  PROBARA_SNAP_BASE_BRANCH: { env: 'develop', option: 'develop' },
  PROBARA_SNAP_PULL_REQUEST: { env: '40', option: 40 },
  PROBARA_SNAP_MODE: { env: 'monitoring', option: 'monitoring' },
  PROBARA_SNAP_SUBSET: { env: 'true', option: true },
  PROBARA_SNAP_SKIPPED: { env: 'true', option: true },
  PROBARA_SNAP_REFERENCE_BRANCH: { env: 'release', option: 'release' },
  PROBARA_SNAP_REFERENCE_COMMIT: { env: 'b'.repeat(40), option: 'b'.repeat(40) },
  PROBARA_SNAP_DIFF: { env: 'tolerant', option: 'tolerant' },
  PROBARA_SNAP_DEFAULTS: { env: '{"hide":[".clock"]}', option: { hide: ['.clock'] } },
  PROBARA_SNAP_ALLOW_EMPTY: { env: 'true', option: true },
  PROBARA_SNAP_OUTPUT: { env: '.probara-snap', option: '.probara-snap' },
  PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE: { env: 'true', option: true },
  PROBARA_STATUS_MAPPING: { env: 'failed=blocked', option: { failed: 'blocked' } },
  PROBARA_STATUS_FILTER: { env: 'skipped', option: ['skipped'] },
  PROBARA_RESULTS_FILE: { env: 'probara-results.json', option: 'probara-results.json' },
  PROBARA_ASSIGN_FAILED_TO: {
    env: 'ana@example.com,bo@example.com',
    option: ['ana@example.com', 'bo@example.com'],
  },
  PROBARA_DEBUG: { env: 'true', option: true },
};

/** `{ run: { name: value } }` for `run.name`. */
function optionsWith(path: string, value: unknown): ProbaraVitestOptions {
  const [head = '', field] = path.split('.');
  return field === undefined ? { [head]: value } : { [head]: { [field]: value } };
}

describe('docs/configuration.md options table', () => {
  it('has one row per option of the reporter, and no other', () => {
    expect(rows.map((row) => row.option).sort()).toEqual(
      settings.map((option) => option.name).sort(),
    );
    expect(new Set(rows.map((row) => row.option)).size).toBe(rows.length);
  });

  it.each(settings.map((option) => [option.name, option] as const))(
    '%s has the type of the option',
    (name, option) => {
      expect(rows.find((row) => row.option === name)?.type).toBe(option.type);
    },
  );

  it('names every PROBARA_* variable the code reads, once', () => {
    const named = rows.map((row) => row.variable).filter((variable) => variable !== NONE);
    expect([...named].sort()).toEqual(variablesInSource());
  });

  it.each(
    rows
      .filter((row) => row.variable !== NONE)
      .map((row) => [`${row.variable} is ${row.option}`, row] as const),
  )('%s', (_label, row) => {
    const sample = SAMPLES[row.variable];
    expect(sample, `a sample value of ${row.variable} in SAMPLES`).toBeDefined();
    const base = sample?.base ?? {};
    const job = { ...CREDENTIALS, ...sample?.job };
    // Messages name where a setting came from: the variable, or the option.
    const unnamed = (value: unknown) =>
      JSON.parse(
        JSON.stringify(value)
          .replaceAll(`the ${row.option} option`, '<setting>')
          .replaceAll(row.variable, '<setting>')
          .replaceAll(row.option, '<setting>'),
      ) as unknown;
    const byVariable = unnamed(probe(base, { ...job, [row.variable]: sample?.env ?? '' }));
    const byOption = unnamed(probe({ ...base, ...optionsWith(row.option, sample?.option) }, job));

    expect(byVariable).toEqual(byOption);
    expect(byVariable).not.toEqual(unnamed(probe(base, job)));
  });

  it.each(
    rows
      .filter((row) => /^`(?:true|false|\d+|https:\/\/\S+)`$/.test(row.defaultValue))
      .map((row) => [row.option, row] as const),
  )('%s defaults to what the configuration resolves', (name, row) => {
    const resolved = probe({}, CREDENTIALS) as {
      resolution: { config: Record<string, unknown> };
      own: Record<string, unknown>;
    };
    const value = OWN_SETTINGS.includes(name)
      ? resolved.own[name]
      : resolved.resolution.config[name];
    expect(String(value)).toBe(plain(row.defaultValue));
  });
});

describe('docs/configuration.md runtime options table', () => {
  it('has one row per seam of the reporter, with its type', () => {
    expect(runtimeRows.map((row) => [row.option, row.type]).sort()).toEqual(
      runtime.map((option) => [option.name, option.type]).sort(),
    );
  });
});
