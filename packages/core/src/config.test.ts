import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyStatusRules,
  resolveBooleanSetting,
  resolveTextSetting,
  resolveConfig,
  resolveUrlTemplateSetting,
  reportIntoCreatedRun,
  reuseRuns,
  runUlidOf,
  type ConfigResolution,
  type ProbaraOptions,
  type ResolvedConfig,
} from './config.js';

const TOKEN = 'probara_secretTOKEN123';
const RUN_ULID = '01J9Z3K4M5N6P7Q8R9S0T1V2W3';
const ENV_ULID = '01J9Z3K4M5N6P7Q8R9S0T1V2W4';
const now = () => new Date('2026-09-29T14:05:59.000Z');
const credentials = { PROBARA_API_TOKEN: TOKEN, PROBARA_PROJECT: 'SHOP' };

type Env = Record<string, string | undefined>;

function resolveWith(options: ProbaraOptions = {}, env: Env = credentials): ConfigResolution {
  return resolveConfig(options, env, { now });
}

function configOf(options: ProbaraOptions = {}, env: Env = credentials): ResolvedConfig {
  const resolution = resolveWith(options, env);
  if (!resolution.ok) throw new Error(`expected a config, got ${JSON.stringify(resolution)}`);
  return resolution.config;
}

function problemsOf(options: ProbaraOptions, env: Env = credentials): string[] {
  const resolution = resolveWith(options, env);
  if (resolution.ok || resolution.disabled) {
    throw new Error(`expected problems, got ${JSON.stringify(resolution)}`);
  }
  return resolution.problems;
}

describe('resolveConfig', () => {
  it('resolves every default from the token and project in the environment', () => {
    expect(resolveWith()).toEqual({
      ok: true,
      warnings: [],
      config: {
        apiToken: TOKEN,
        projectId: 'SHOP',
        baseUrl: 'https://app.probara.net',
        run: { name: 'Automated run 2026-09-29 14:05 UTC', configurationUlids: [], tags: [] },
        source: {},
        sendSource: true,
        upload: { ci: false },
        quarantine: 'on',
        repeatNewTests: true,
        createMissingCases: true,
        closeRun: true,
        rootDir: process.cwd(),
        debug: false,
        chunkSize: 500,
        timeoutMs: 30000,
        maxRetries: 4,
        uploadAttachments: true,
        attachmentConcurrency: 2,
        statusMapping: {},
        statusFilter: [],
        projects: [],
      },
    });
  });

  it('reads every setting from PROBARA_* variables', () => {
    const suite = '01J9Z3K4M5N6P7Q8R9S0T1V2W5';
    expect(
      configOf(
        {},
        {
          PROBARA_API_TOKEN: ` ${TOKEN} `,
          PROBARA_PROJECT: ' WEB ',
          PROBARA_BASE_URL: 'https://probara.acme.test/',
          PROBARA_RUN_NAME: 'Nightly',
          PROBARA_ENVIRONMENT_ID: RUN_ULID.toLowerCase(),
          PROBARA_MILESTONE_ID: ENV_ULID,
          PROBARA_CONFIGURATION_ULIDS: `${RUN_ULID}, ${ENV_ULID.toLowerCase()} ,`,
          PROBARA_RUN_TAGS: 'nightly, smoke',
          PROBARA_CREATE_MISSING_CASES: 'false',
          PROBARA_SUITE_ULID: suite,
          PROBARA_CLOSE_RUN: 'no',
          PROBARA_DEBUG: '1',
          PROBARA_UPLOAD_ATTACHMENTS: 'off',
          PROBARA_STATUS_MAPPING: 'failed=blocked',
          PROBARA_STATUS_FILTER: 'skipped',
        },
      ),
    ).toEqual({
      apiToken: TOKEN,
      projectId: 'WEB',
      baseUrl: 'https://probara.acme.test',
      run: {
        name: 'Nightly',
        environmentId: RUN_ULID,
        milestoneId: ENV_ULID,
        configurationUlids: [RUN_ULID, ENV_ULID],
        tags: ['nightly', 'smoke'],
      },
      source: {},
      sendSource: true,
      upload: { ci: false },
      quarantine: 'on',
      repeatNewTests: true,
      createMissingCases: false,
      suiteUlid: suite,
      closeRun: false,
      rootDir: process.cwd(),
      debug: true,
      chunkSize: 500,
      timeoutMs: 30000,
      maxRetries: 4,
      uploadAttachments: false,
      attachmentConcurrency: 2,
      statusMapping: { failed: 'blocked' },
      statusFilter: ['skipped'],
      projects: [],
    });
  });

  it('lets explicit options win over the environment, and never lets undefined overwrite it', () => {
    const env = {
      ...credentials,
      PROBARA_BASE_URL: 'https://env.acme.test',
      PROBARA_RUN_NAME: 'From env',
      PROBARA_DEBUG: 'true',
      PROBARA_UPLOAD_ATTACHMENTS: 'false',
    };
    const config = configOf(
      {
        apiToken: 'probara_other',
        projectId: 'OPT',
        baseUrl: 'http://localhost:8787',
        run: { name: 'From options', tags: undefined },
        debug: false,
        createMissingCases: undefined,
        clientName: 'probara-playwright/0.1.0',
        rootDir: 'e2e',
        chunkSize: 100,
        timeoutMs: 5000,
        maxRetries: 0,
        uploadAttachments: true,
        attachmentConcurrency: 8,
      },
      env,
    );
    expect(config).toMatchObject({
      apiToken: 'probara_other',
      projectId: 'OPT',
      baseUrl: 'http://localhost:8787',
      run: { name: 'From options', tags: [] },
      debug: false,
      createMissingCases: true,
      clientName: 'probara-playwright/0.1.0',
      rootDir: resolve('e2e'),
      chunkSize: 100,
      timeoutMs: 5000,
      maxRetries: 0,
      uploadAttachments: true,
      attachmentConcurrency: 8,
    });
    expect(configOf({ apiToken: undefined, baseUrl: undefined }, env)).toMatchObject({
      apiToken: TOKEN,
      baseUrl: 'https://env.acme.test',
    });
  });

  it('treats blank values as unset', () => {
    expect(configOf({ projectId: '  ' }, { ...credentials, PROBARA_BASE_URL: ' ' })).toMatchObject({
      projectId: 'SHOP',
      baseUrl: 'https://app.probara.net',
    });
  });

  it('returns an immutable config', () => {
    const config = configOf({ run: { tags: ['a'] } });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.run)).toBe(true);
    expect(Object.isFrozen(config.source)).toBe(true);
    if ('tags' in config.run) expect(Object.isFrozen(config.run.tags)).toBe(true);
  });

  describe('enabling', () => {
    it('is disabled by enabled: false or a false PROBARA_ENABLED, in any case', () => {
      expect(resolveWith({ enabled: false })).toEqual({
        ok: false,
        disabled: true,
        cause: 'disabled',
        reason: 'Probara reporting is disabled by the enabled option',
        warnings: [],
      });
      for (const value of ['false', '0', 'No', 'OFF']) {
        expect(resolveWith({}, { ...credentials, PROBARA_ENABLED: value })).toEqual({
          ok: false,
          disabled: true,
          cause: 'disabled',
          reason: 'Probara reporting is disabled by PROBARA_ENABLED',
          warnings: [],
        });
      }
    });

    it('lets enabled: true win over a false PROBARA_ENABLED', () => {
      expect(resolveWith({ enabled: true }, { ...credentials, PROBARA_ENABLED: 'false' }).ok).toBe(
        true,
      );
      expect(resolveWith({}, { ...credentials, PROBARA_ENABLED: 'yes' }).ok).toBe(true);
    });

    it('stays quietly disabled when neither a token nor a project is configured', () => {
      expect(resolveWith({}, {})).toEqual({
        ok: false,
        disabled: true,
        cause: 'not_configured',
        reason:
          'Probara reporting is not configured: set PROBARA_API_TOKEN and PROBARA_PROJECT to enable it',
        warnings: [],
      });
    });

    it('says reporting was turned off, not left unconfigured, when both hold', () => {
      const off = resolveWith({}, { PROBARA_ENABLED: 'false' });
      expect(!off.ok && off.disabled && off.cause).toBe('disabled');
      const unconfigured = resolveWith({ enabled: true }, {});
      expect(!unconfigured.ok && unconfigured.disabled && unconfigured.cause).toBe(
        'not_configured',
      );
    });

    it('reports the missing half when only the token or only the project is set', () => {
      expect(problemsOf({}, { PROBARA_API_TOKEN: TOKEN })).toEqual([
        'The project is not set: pass projectId or set PROBARA_PROJECT',
      ]);
      expect(problemsOf({ projectId: 'SHOP' }, {})).toEqual([
        'The API token is not set: pass apiToken or set PROBARA_API_TOKEN',
      ]);
    });

    it('rejects a project that is not a project code, never echoing it', () => {
      expect(problemsOf({ projectId: 'shop' })).toEqual([
        'projectId is not a project code (capital letters and digits, such as WEB)',
      ]);
      for (const code of ['shop-e2e', '1SHOP', 'SHOP_E2E', 'SHOP E2E', 'Shop']) {
        const problems = problemsOf({}, { ...credentials, PROBARA_PROJECT: code });
        expect(problems).toEqual([
          'PROBARA_PROJECT is not a project code (capital letters and digits, such as WEB)',
        ]);
      }
    });

    it('rejects a project that is not a project code even without a token, and only that', () => {
      expect(problemsOf({}, { PROBARA_PROJECT: 'web' })).toEqual([
        'PROBARA_PROJECT is not a project code (capital letters and digits, such as WEB)',
        'The API token is not set: pass apiToken or set PROBARA_API_TOKEN',
      ]);
    });

    it('takes a project code of capital letters and digits', () => {
      expect(configOf({}, { ...credentials, PROBARA_PROJECT: 'E2E2' }).projectId).toBe('E2E2');
      expect(configOf({ projectId: ' W ' }).projectId).toBe('W');
    });
  });

  describe('baseUrl', () => {
    it('must be an http(s) URL without a query or fragment', () => {
      expect(problemsOf({ baseUrl: 'ftp://probara.acme.test' })).toEqual([
        'baseUrl must be an http(s) URL without a query or fragment',
      ]);
      expect(problemsOf({}, { ...credentials, PROBARA_BASE_URL: 'app.probara.net' })).toEqual([
        'PROBARA_BASE_URL must be an http(s) URL without a query or fragment',
      ]);
      expect(problemsOf({ baseUrl: 'https://app.probara.net/?x=1' })).toHaveLength(1);
    });

    it('keeps a path prefix without its trailing slashes', () => {
      expect(configOf({ baseUrl: 'https://acme.test/probara//' }).baseUrl).toBe(
        'https://acme.test/probara',
      );
    });
  });

  describe('run', () => {
    it('reuses a run by ULID, trimmed and uppercased, and leaves it open by default', () => {
      const config = configOf({ run: { ulid: ` ${RUN_ULID.toLowerCase()} ` } });
      expect(config.run).toEqual({ ulid: RUN_ULID });
      expect(config.closeRun).toBe(false);
      expect(configOf({}, { ...credentials, PROBARA_RUN_ULID: ENV_ULID }).run).toEqual({
        ulid: ENV_ULID,
      });
    });

    it('closes a reused run only when asked', () => {
      expect(configOf({ run: { ulid: RUN_ULID }, closeRun: true }).closeRun).toBe(true);
      expect(
        configOf({}, { ...credentials, PROBARA_RUN_ULID: RUN_ULID, PROBARA_CLOSE_RUN: 'true' })
          .closeRun,
      ).toBe(true);
      expect(configOf({ closeRun: false }).closeRun).toBe(false);
    });

    it('reuses the run of PROBARA_RUN_ULID under GitHub Actions: no CI run grouping, left open', () => {
      const config = configOf(
        {},
        {
          ...credentials,
          GITHUB_ACTIONS: 'true',
          GITHUB_REPOSITORY: 'acme/shop',
          GITHUB_RUN_ID: '9',
          PROBARA_RUN_ULID: RUN_ULID,
        },
      );
      expect(config.run).toEqual({ ulid: RUN_ULID });
      expect(config.closeRun).toBe(false);
    });

    it('rejects a PROBARA_RUN_ULID that is no ULID', () => {
      expect(problemsOf({}, { ...credentials, PROBARA_RUN_ULID: 'run-1' })).toEqual([
        'PROBARA_RUN_ULID is not a ULID',
      ]);
    });

    it('ignores new-run fields with a warning when reusing a run', () => {
      const env = { ...credentials, PROBARA_RUN_ULID: RUN_ULID, PROBARA_RUN_TAGS: 'smoke' };
      const resolution = resolveWith({ run: { name: 'Nightly', milestoneId: ENV_ULID } }, env);
      expect(resolution).toMatchObject({ ok: true, config: { run: { ulid: RUN_ULID } } });
      expect(resolution.warnings).toEqual([
        'Ignored name, milestoneId and tags: a reused run (run.ulid) keeps its own',
      ]);
    });

    it('rejects ids that are not ULIDs, naming where they came from', () => {
      expect(
        problemsOf(
          { run: { ulid: 'run-1' }, suiteUlid: 'suite' },
          { ...credentials, PROBARA_ENVIRONMENT_ID: 'staging' },
        ),
      ).toEqual(['run.ulid is not a ULID', 'suiteUlid is not a ULID']);
      expect(
        problemsOf(
          {},
          {
            ...credentials,
            PROBARA_ENVIRONMENT_ID: 'staging',
            PROBARA_MILESTONE_ID: 'm1',
            PROBARA_CONFIGURATION_ULIDS: `${RUN_ULID},chrome`,
            PROBARA_SUITE_ULID: 'root',
          },
        ),
      ).toEqual([
        'PROBARA_ENVIRONMENT_ID is not a ULID',
        'PROBARA_MILESTONE_ID is not a ULID',
        'PROBARA_CONFIGURATION_ULIDS holds a value that is not a ULID',
        'PROBARA_SUITE_ULID is not a ULID',
      ]);
    });

    it('rejects more than 20 configuration ULIDs', () => {
      const ulids = Array.from(
        { length: 21 },
        (_, i) => `01J9Z3K4M5N6P7Q8R9S0T1V2${String(i).padStart(2, '0')}`,
      );
      expect(configOf({ run: { configurationUlids: ulids.slice(0, 20) } }).run).toMatchObject({
        configurationUlids: ulids.slice(0, 20),
      });
      expect(problemsOf({ run: { configurationUlids: ulids } })).toEqual([
        'run.configurationUlids holds more than 20 ULIDs',
      ]);
    });

    it('cleans tags: trimmed, blank dropped, de-duplicated, truncated and capped at 50', () => {
      expect(configOf({ run: { tags: [' smoke ', '', 'smoke', 'ui', '  '] } }).run).toMatchObject({
        tags: ['smoke', 'ui'],
      });
      const long = configOf({ run: { tags: ['t'.repeat(90)] } }).run;
      expect(long).toMatchObject({ tags: [`${'t'.repeat(79)}…`] });

      const tags = Array.from({ length: 53 }, (_, i) => `tag-${i}`);
      const resolution = resolveWith({ run: { tags } });
      expect(resolution).toMatchObject({ ok: true, config: { run: { tags: tags.slice(0, 50) } } });
      expect(resolution.warnings).toEqual(['Dropped 3 run tags beyond the limit of 50']);
    });

    it('normalizes the name to one line and truncates it to 200 characters with a warning', () => {
      expect(configOf({ run: { name: '  Nightly\n\tsmoke  ' } }).run).toMatchObject({
        name: 'Nightly smoke',
      });
      const resolution = resolveWith({ run: { name: 'n'.repeat(250) } });
      expect(resolution).toMatchObject({
        ok: true,
        config: { run: { name: `${'n'.repeat(199)}…` } },
      });
      expect(resolution.warnings).toEqual(['Truncated the run name to 200 characters']);
    });

    it('names a new run after the CI build when there is one', () => {
      const env = {
        ...credentials,
        GITHUB_ACTIONS: 'true',
        GITHUB_WORKFLOW: 'E2E',
        GITHUB_RUN_NUMBER: '314',
      };
      expect(configOf({}, env).run).toMatchObject({ name: 'E2E #314' });
      expect(configOf({ run: { name: 'Mine' } }, env).run).toMatchObject({ name: 'Mine' });
    });
  });

  describe('run references by name', () => {
    it('reads the description, environment, milestone, plan and configurations of a new run', () => {
      const fromEnv = configOf(
        {},
        {
          ...credentials,
          PROBARA_RUN_DESCRIPTION: '  Nightly regression\r\nof the shop  ',
          PROBARA_ENVIRONMENT: ' staging ',
          PROBARA_MILESTONE: 'M-3',
          PROBARA_PLAN: 'Release plan',
          PROBARA_CONFIGURATIONS: ' Browser = Chrome , OS=Linux=LTS ,',
        },
      );
      expect(fromEnv.run).toEqual({
        name: 'Automated run 2026-09-29 14:05 UTC',
        description: 'Nightly regression\nof the shop',
        environment: 'staging',
        milestone: 'M-3',
        plan: 'Release plan',
        configurations: [
          { group: 'Browser', name: 'Chrome' },
          { group: 'OS', name: 'Linux=LTS' },
        ],
        configurationUlids: [],
        tags: [],
      });
      const fromOptions = configOf(
        {
          run: {
            environment: 'prod',
            milestone: 'Sprint 12',
            plan: 'PLAN-2',
            configurations: [{ group: ' Browser ', name: ' Firefox ' }],
          },
        },
        { ...credentials, PROBARA_ENVIRONMENT: 'staging', PROBARA_PLAN: 'Other' },
      );
      expect(fromOptions.run).toMatchObject({
        environment: 'prod',
        milestone: 'Sprint 12',
        plan: 'PLAN-2',
        configurations: [{ group: 'Browser', name: 'Firefox' }],
      });
    });

    it('rejects both forms of one reference, naming where each came from', () => {
      expect(
        problemsOf(
          { run: { environment: 'staging', configurations: [{ group: 'OS', name: 'Linux' }] } },
          {
            ...credentials,
            PROBARA_ENVIRONMENT_ID: ENV_ULID,
            PROBARA_MILESTONE_ID: RUN_ULID,
            PROBARA_MILESTONE: 'M-1',
            PROBARA_CONFIGURATION_ULIDS: RUN_ULID,
          },
        ),
      ).toEqual([
        'PROBARA_ENVIRONMENT_ID and run.environment both name the environment of the run: set one of them',
        'PROBARA_MILESTONE_ID and PROBARA_MILESTONE both name the milestone of the run: set one of them',
        'PROBARA_CONFIGURATION_ULIDS and run.configurations both name the configurations of the run: set one of them',
      ]);
    });

    it('rejects references over their limits, malformed configurations and a group named twice', () => {
      expect(
        problemsOf({
          run: {
            environment: 'e'.repeat(81),
            milestone: 'm'.repeat(256),
            plan: 'p'.repeat(201),
          },
        }),
      ).toEqual([
        'run.environment is longer than 80 characters',
        'run.milestone is longer than 255 characters',
        'run.plan is longer than 200 characters',
      ]);
      expect(problemsOf({}, { ...credentials, PROBARA_CONFIGURATIONS: 'Browser' })).toEqual([
        'PROBARA_CONFIGURATIONS must be a comma-separated list of <group>=<name>',
      ]);
      expect(
        problemsOf({
          run: { configurations: [{ group: 'OS' }] as { group: string; name: string }[] },
        }),
      ).toEqual(['run.configurations must be a list of { group, name } pairs of strings']);
      expect(
        problemsOf({}, { ...credentials, PROBARA_CONFIGURATIONS: 'OS=Linux,OS=macOS' }),
      ).toEqual(['PROBARA_CONFIGURATIONS names the group OS twice']);
      expect(
        problemsOf({ run: { configurations: [{ group: 'OS', name: 'x'.repeat(121) }] } }),
      ).toEqual(['run.configurations holds a name longer than 120 characters']);
      const many = Array.from({ length: 21 }, (_, index) => `G${index}=v`).join(',');
      expect(problemsOf({}, { ...credentials, PROBARA_CONFIGURATIONS: many })).toEqual([
        'PROBARA_CONFIGURATIONS holds more than 20 configurations',
      ]);
      // The same pair twice is one configuration.
      expect(
        configOf({}, { ...credentials, PROBARA_CONFIGURATIONS: 'OS=Linux,OS=Linux' }).run,
      ).toMatchObject({ configurations: [{ group: 'OS', name: 'Linux' }] });
    });

    it('cuts a long description with a warning', () => {
      const resolution = resolveWith({ run: { description: 'd'.repeat(2100) } });
      expect(resolution).toMatchObject({
        ok: true,
        config: { run: { description: `${'d'.repeat(1999)}…` } },
      });
      expect(resolution.warnings).toEqual(['Truncated the run description to 2000 characters']);
    });

    it('ignores them with a warning when reusing a run', () => {
      const resolution = resolveWith(
        { run: { ulid: RUN_ULID, plan: 'Release plan' } },
        { ...credentials, PROBARA_ENVIRONMENT: 'staging', PROBARA_RUN_DESCRIPTION: 'Nightly' },
      );
      expect(resolution).toMatchObject({ ok: true, config: { run: { ulid: RUN_ULID } } });
      expect(resolution.warnings).toEqual([
        'Ignored description, environment and plan: a reused run (run.ulid) keeps its own',
      ]);
    });

    it('sends the description, environment and tags with the new run of every project', () => {
      const resolution = resolveWith({
        projects: ['WEB'],
        run: {
          ulid: RUN_ULID,
          description: 'Nightly',
          environment: 'staging',
          tags: ['nightly'],
        },
      });
      expect(resolution).toMatchObject({
        ok: true,
        config: {
          run: { ulid: RUN_ULID },
          projects: [
            {
              projectId: 'WEB',
              run: { description: 'Nightly', environment: 'staging', tags: ['nightly'] },
            },
          ],
        },
      });
      expect(resolution.warnings).toEqual([
        expect.stringMatching(/^The run of SHOP is reused \(run\.ulid\), but WEB has no run/),
      ]);
    });

    it('sends the milestone, plan and configurations with the run of the project only, with a warning', () => {
      const resolution = resolveWith({
        projects: ['WEB', 'API'],
        run: {
          environment: 'staging',
          milestone: 'Sprint 12',
          plan: 'Smoke',
          configurations: [{ group: 'OS', name: 'Linux' }],
        },
      });
      expect(resolution).toMatchObject({
        ok: true,
        config: {
          run: {
            environment: 'staging',
            milestone: 'Sprint 12',
            plan: 'Smoke',
            configurations: [{ group: 'OS', name: 'Linux' }],
          },
        },
      });
      if (!resolution.ok) throw new Error('expected a configuration');
      for (const project of resolution.config.projects) {
        expect(project.run).toEqual({
          name: 'Automated run 2026-09-29 14:05 UTC',
          environment: 'staging',
          configurationUlids: [],
          tags: [],
        });
      }
      expect(resolution.warnings).toEqual([
        'Sent milestone, plan and configurations with the run of SHOP only: they belong to one project. Create the runs of WEB and API with their own (probara run create --project <code>) and pass them in run.ulids',
      ]);
    });

    it('ignores the milestone, plan and configurations of a reused run of the project, even with new runs elsewhere', () => {
      const resolution = resolveWith({
        projects: ['WEB'],
        run: { ulid: RUN_ULID, milestone: 'Sprint 12', plan: 'Smoke' },
      });
      expect(resolution).toMatchObject({
        ok: true,
        config: { projects: [{ projectId: 'WEB', run: { configurationUlids: [], tags: [] } }] },
      });
      if (!resolution.ok) throw new Error('expected a configuration');
      expect(resolution.config.projects[0]?.run).not.toHaveProperty('milestone');
      expect(resolution.config.projects[0]?.run).not.toHaveProperty('plan');
      expect(resolution.warnings).toEqual([
        expect.stringMatching(/^The run of SHOP is reused \(run\.ulid\), but WEB has no run/),
        'Ignored milestone and plan: a reused run (run.ulid) keeps its own',
      ]);
    });
  });

  describe('projects', () => {
    const WEB_RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2W6';
    const API_RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2W7';

    it('has no other project by default', () => {
      expect(configOf().projects).toEqual([]);
    });

    it('gives each listed project a new run with the name and tags of the configured one', () => {
      const config = configOf({
        projects: ['WEB', ' API ', 'WEB', '', 'SHOP'],
        run: { name: 'Nightly', tags: ['smoke'] },
      });
      expect(config.run).toEqual({ name: 'Nightly', configurationUlids: [], tags: ['smoke'] });
      expect(config.projects).toEqual([
        {
          projectId: 'WEB',
          run: { name: 'Nightly', configurationUlids: [], tags: ['smoke'] },
          closeRun: true,
        },
        {
          projectId: 'API',
          run: { name: 'Nightly', configurationUlids: [], tags: ['smoke'] },
          closeRun: true,
        },
      ]);
    });

    it('reads PROBARA_PROJECTS and PROBARA_RUN_ULIDS, leaving reused runs open by default', () => {
      const config = configOf(
        {},
        {
          ...credentials,
          PROBARA_PROJECTS: 'WEB,API',
          PROBARA_RUN_ULIDS: ` WEB=${WEB_RUN.toLowerCase()} , SHOP=${RUN_ULID},`,
        },
      );
      expect(config.run).toEqual({ ulid: RUN_ULID });
      expect(config.closeRun).toBe(false);
      expect(config.projects).toEqual([
        { projectId: 'WEB', run: { ulid: WEB_RUN }, closeRun: false },
        {
          projectId: 'API',
          run: { name: 'Automated run 2026-09-29 14:05 UTC', configurationUlids: [], tags: [] },
          closeRun: true,
        },
      ]);
    });

    it('takes the options over the variables, and closeRun for every run', () => {
      const env = { ...credentials, PROBARA_PROJECTS: 'API', PROBARA_RUN_ULIDS: `API=${API_RUN}` };
      const config = configOf(
        { projects: ['WEB'], run: { ulids: { WEB: WEB_RUN } }, closeRun: true },
        env,
      );
      expect(config.projects).toEqual([
        { projectId: 'WEB', run: { ulid: WEB_RUN }, closeRun: true },
      ]);
      expect(config.closeRun).toBe(true);
    });

    it('closes the run of each project by closeRuns, unless closeRun is set', () => {
      const options: ProbaraOptions = {
        projects: ['WEB', 'API'],
        run: { ulid: RUN_ULID, ulids: { WEB: WEB_RUN } },
        closeRuns: { SHOP: true, WEB: false },
      };
      const config = configOf(options);
      expect(config.closeRun).toBe(true);
      expect(config.projects.map((project) => [project.projectId, project.closeRun])).toEqual([
        ['WEB', false],
        // Not listed: the default, a new run closes.
        ['API', true],
      ]);
      const explicit = configOf(options, { ...credentials, PROBARA_CLOSE_RUN: 'false' });
      expect(explicit.closeRun).toBe(false);
      expect(explicit.projects.map((project) => project.closeRun)).toEqual([false, false]);
      expect(
        problemsOf({ closeRuns: { SHOP: 'yes' } as unknown as Record<string, boolean> }),
      ).toEqual(['closeRuns must map project codes to true or false']);
    });

    it('warns that each reporter creates its own run in a listed project without a run to reuse', () => {
      const resolution = resolveWith(
        { projects: ['WEB', 'API', 'OPS'], run: { ulids: { API: API_RUN } } },
        { ...credentials, PROBARA_RUN_ULID: RUN_ULID },
      );
      expect(resolution.warnings).toEqual([
        'The run of SHOP is reused (PROBARA_RUN_ULID), but WEB and OPS have no run in run.ulids: each reporter creates its own run there. For shards that share runs, create one per project (probara run create --project <code>) and pass them in run.ulids (PROBARA_RUN_ULIDS)',
      ]);
      // Every listed project reuses one: nothing to warn about.
      expect(
        resolveWith({ projects: ['WEB'], run: { ulid: RUN_ULID, ulids: { WEB: WEB_RUN } } })
          .warnings,
      ).toEqual([]);
    });

    it('accepts the same run in run.ulid and in run.ulids of the configured project', () => {
      expect(configOf({ run: { ulid: RUN_ULID, ulids: { SHOP: RUN_ULID } } }).run).toEqual({
        ulid: RUN_ULID,
      });
    });

    it('keeps the new-run fields a run of another project uses when the configured run is reused', () => {
      const resolution = resolveWith({
        projects: ['WEB'],
        run: { ulid: RUN_ULID, name: 'Nightly', tags: ['smoke'], milestoneId: ENV_ULID },
      });
      expect(resolution).toMatchObject({
        ok: true,
        config: {
          run: { ulid: RUN_ULID },
          projects: [
            {
              projectId: 'WEB',
              run: { name: 'Nightly', configurationUlids: [], tags: ['smoke'] },
            },
          ],
        },
      });
      expect(resolution.warnings).toEqual([
        'The run of SHOP is reused (run.ulid), but WEB has no run in run.ulids: each reporter creates its own run there. For shards that share runs, create one per project (probara run create --project <code>) and pass them in run.ulids (PROBARA_RUN_ULIDS)',
        'Ignored milestoneId: a reused run (run.ulid) keeps its own',
      ]);
    });

    it('warns that environments, milestones and configurations only apply to the configured project', () => {
      const resolution = resolveWith({
        projects: ['WEB', 'API'],
        run: { environmentId: RUN_ULID, configurationUlids: [ENV_ULID], ulids: { API: API_RUN } },
      });
      expect(resolution).toMatchObject({
        ok: true,
        config: {
          run: { environmentId: RUN_ULID, configurationUlids: [ENV_ULID] },
          projects: [
            { projectId: 'WEB', run: { configurationUlids: [] } },
            { projectId: 'API', run: { ulid: API_RUN } },
          ],
        },
      });
      expect(resolution.warnings).toEqual([
        'Sent environmentId and configurationUlids with the run of SHOP only: they belong to one project. Create the runs of WEB with their own (probara run create --project <code>) and pass them in run.ulids',
      ]);
    });

    it('warns about a run of run.ulids whose project is not listed, and ignores it', () => {
      const resolution = resolveWith({ projects: ['WEB'], run: { ulids: { API: API_RUN } } });
      expect(resolution).toMatchObject({ ok: true, config: { projects: [{ projectId: 'WEB' }] } });
      expect(resolution.warnings).toEqual([
        'Ignored the run of API in run.ulids: API is not the project nor one of projects',
      ]);
    });

    it('rejects project codes, runs and maps that are malformed, never echoing a value', () => {
      expect(problemsOf({ projects: ['WEB', 'api', 'X-1'] })).toEqual([
        'projects holds a value that is not a project code (capital letters and digits, such as WEB)',
      ]);
      expect(problemsOf({}, { ...credentials, PROBARA_PROJECTS: 'WEB,web' })).toEqual([
        'PROBARA_PROJECTS holds a value that is not a project code (capital letters and digits, such as WEB)',
      ]);
      expect(problemsOf({ projects: 'WEB' as unknown as string[] })).toEqual([
        'projects must be a list of strings',
      ]);
      expect(problemsOf({ projects: ['WEB'], run: { ulids: { WEB: 'run-1' } } })).toEqual([
        'run.ulids holds a value that is not a ULID',
      ]);
      expect(problemsOf({ run: { ulids: ['x'] as unknown as Record<string, string> } })).toEqual([
        'run.ulids must map project codes to run ULIDs',
      ]);
      for (const text of ['WEB', `WEB=${WEB_RUN}=x`, `=${WEB_RUN}`]) {
        expect(problemsOf({}, { ...credentials, PROBARA_RUN_ULIDS: text })).toEqual([
          'PROBARA_RUN_ULIDS must be a comma-separated list of <project>=<run ULID>',
        ]);
      }
      expect(
        problemsOf({}, { ...credentials, PROBARA_RUN_ULIDS: `WEB=${WEB_RUN},WEB=${API_RUN}` }),
      ).toEqual(['PROBARA_RUN_ULIDS names the run of a project twice']);
      expect(
        problemsOf({}, { ...credentials, PROBARA_RUN_ULIDS: `WEB=nope`, PROBARA_PROJECTS: 'WEB' }),
      ).toEqual(['PROBARA_RUN_ULIDS holds a value that is not a ULID']);
    });

    it('rejects run.ulid and a different run of the configured project in run.ulids', () => {
      expect(
        problemsOf(
          { run: { ulids: { SHOP: WEB_RUN } } },
          { ...credentials, PROBARA_RUN_ULID: RUN_ULID },
        ),
      ).toEqual(['PROBARA_RUN_ULID and run.ulids name different runs of SHOP']);
    });

    it('reads __proto__ in PROBARA_RUN_ULIDS as a project code like any other', () => {
      expect(problemsOf({}, { ...credentials, PROBARA_RUN_ULIDS: `__proto__=${WEB_RUN}` })).toEqual(
        [
          'PROBARA_RUN_ULIDS holds a value that is not a project code (capital letters and digits, such as WEB)',
        ],
      );
    });
  });

  describe('resultsFile', () => {
    it('has none by default', () => {
      expect(configOf()).not.toHaveProperty('resultsFile');
    });

    it('resolves the option over PROBARA_RESULTS_FILE against the current directory', () => {
      expect(configOf({ resultsFile: ' out/probara.json ' }).resultsFile).toBe(
        resolve('out/probara.json'),
      );
      expect(
        configOf({}, { ...credentials, PROBARA_RESULTS_FILE: '/tmp/results.json' }).resultsFile,
      ).toBe('/tmp/results.json');
      expect(configOf({}, { ...credentials, PROBARA_RESULTS_FILE: ' ' })).not.toHaveProperty(
        'resultsFile',
      );
    });

    it('rejects a resultsFile that is not a string', () => {
      expect(problemsOf({ resultsFile: 3 as unknown as string })).toEqual([
        'resultsFile must be a string',
      ]);
    });
  });

  describe('source', () => {
    const githubEnv = {
      ...credentials,
      GITHUB_ACTIONS: 'true',
      GITHUB_REF_NAME: 'main',
      GITHUB_SHA: 'a1b2c3d',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: 'acme/shop',
      GITHUB_RUN_ID: '9',
    };
    const githubRun = {
      provider: 'github_actions',
      repository: 'acme/shop',
      ciRunId: '9',
    };

    it('is detected from the CI environment', () => {
      expect(configOf({}, githubEnv).source).toEqual({
        branch: 'main',
        commit: 'a1b2c3d',
        buildUrl: 'https://github.com/acme/shop/actions/runs/9',
        ...githubRun,
      });
    });

    it('carries every GitHub Actions field of a pull request job', () => {
      const sha = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0';
      expect(
        configOf(
          {},
          {
            ...githubEnv,
            GITHUB_SHA: sha,
            GITHUB_REF: 'refs/pull/17/merge',
            GITHUB_REF_NAME: '17/merge',
            GITHUB_HEAD_REF: 'feat/cart',
            GITHUB_ACTOR: 'octocat',
            GITHUB_WORKFLOW: 'CI',
            GITHUB_RUN_ATTEMPT: '2',
            GITHUB_JOB: 'e2e',
          },
        ).source,
      ).toEqual({
        provider: 'github_actions',
        repository: 'acme/shop',
        branch: 'feat/cart',
        commit: sha,
        commitAuthor: 'octocat',
        pullRequestNumber: 17,
        workflow: 'CI',
        ciRunId: '9',
        ciRunAttempt: 2,
        ciJob: 'e2e',
        buildUrl: 'https://github.com/acme/shop/actions/runs/9',
      });
    });

    it('names the provider of another CI', () => {
      expect(
        configOf(
          {},
          {
            ...credentials,
            GITLAB_CI: 'true',
            CI_COMMIT_REF_NAME: 'main',
            CI_COMMIT_SHA: 'abc',
            CI_PIPELINE_URL: 'https://gitlab.com/acme/shop/-/pipelines/55',
          },
        ).source,
      ).toEqual({
        provider: 'gitlab_ci',
        branch: 'main',
        commit: 'abc',
        buildUrl: 'https://gitlab.com/acme/shop/-/pipelines/55',
      });
    });

    it('takes explicit fields over detected ones, field by field', () => {
      expect(configOf({ source: { branch: 'release' } }, githubEnv).source).toEqual({
        branch: 'release',
        commit: 'a1b2c3d',
        buildUrl: 'https://github.com/acme/shop/actions/runs/9',
        ...githubRun,
      });
      expect(
        configOf({ source: { ciRunId: '77', ciRunAttempt: 3, provider: 'other' } }, githubEnv)
          .source,
      ).toMatchObject({ provider: 'other', ciRunId: '77', ciRunAttempt: 3 });
    });

    it('drops explicit number fields that are not numbers with a warning', () => {
      const resolution = resolveWith(
        { source: { pullRequestNumber: '17' } as unknown as ProbaraOptions['source'] },
        githubEnv,
      );
      expect(resolution.ok && resolution.config.source).not.toHaveProperty('pullRequestNumber');
      expect(resolution.warnings).toEqual([
        'Ignored source.pullRequestNumber: it must be a number',
      ]);
    });

    it('treats an explicit blank field as unset, falling back to the detected value', () => {
      const resolution = resolveWith({ source: { branch: '  ', commit: '' } }, githubEnv);
      expect(resolution).toMatchObject({
        ok: true,
        warnings: [],
        config: { source: { branch: 'main', commit: 'a1b2c3d' } },
      });
      expect(configOf({ source: { branch: ' ' } }).source).toEqual({});
    });

    it('keeps what only the upload carries apart from the run', () => {
      const config = configOf(
        {
          source: {
            ci: false,
            pullRequestUrl: 'https://git.acme.test/pr/3',
            ciJobUrl: 'https://ci.acme.test/7',
            shard: '1/2',
          },
          variant: ' linux ',
          codeowners: 'docs/OWNERS',
          repeatNewTests: false,
        },
        { ...githubEnv, PROBARA_VARIANT: 'windows' },
      );
      expect(config.source).not.toHaveProperty('shard');
      expect(config.upload).toEqual({
        ci: false,
        pullRequestUrl: 'https://git.acme.test/pr/3',
        jobUrl: 'https://ci.acme.test/7',
        shard: '1/2',
        variant: 'linux',
      });
      expect(config).toMatchObject({
        codeowners: 'docs/OWNERS',
        repeatNewTests: false,
      });
    });

    it('refuses a variant that is too long: a cut one would name another', () => {
      expect(resolveWith({ variant: 'v'.repeat(256) })).toMatchObject({
        ok: false,
        problems: ['variant is longer than 255 characters'],
      });
    });

    it('is not sent at all with source: false', () => {
      expect(configOf({ source: false }, githubEnv).source).toEqual({});
    });

    it('drops invalid fields with a warning', () => {
      const resolution = resolveWith({ source: { commit: 'not a sha' } }, githubEnv);
      expect(resolution).toMatchObject({ ok: true, config: { source: { branch: 'main' } } });
      expect(resolution.ok && resolution.config.source).not.toHaveProperty('commit');
      expect(resolution.warnings).toEqual([
        'Ignored a source commit that is not a 7 to 64 character hex SHA (provider github_actions)',
      ]);
      const elsewhere = resolveWith({ source: { commit: 'not a sha' } });
      expect(elsewhere.warnings).toEqual([
        'Ignored a source commit that is not 1 to 64 visible ASCII characters',
      ]);
    });

    it('closes a new run at the end under GitHub Actions too, unless shards opt out', () => {
      expect(configOf({}, githubEnv).closeRun).toBe(true);
      expect(configOf({ projects: ['WEB'] }, githubEnv).projects).toEqual([
        expect.objectContaining({ projectId: 'WEB', closeRun: true }),
      ]);
      expect(configOf({ closeRun: false }, githubEnv).closeRun).toBe(false);
      expect(configOf({}, { ...githubEnv, PROBARA_CLOSE_RUN: 'false' }).closeRun).toBe(false);
    });
    it('drops explicit fields that are not strings with a warning instead of throwing', () => {
      const wrong = { branch: 42, commit: ['a1b2c3'], buildUrl: { href: 'x' } };
      const resolution = resolveWith({ source: wrong as unknown as ProbaraOptions['source'] });
      expect(resolution).toMatchObject({ ok: true, config: { source: {} } });
      expect(resolution.warnings).toEqual([
        'Ignored source.branch: it must be a string',
        'Ignored source.commit: it must be a string',
        'Ignored source.buildUrl: it must be a string',
      ]);
      const mixed = resolveWith(
        { source: { branch: 7, commit: 'a1b2c3d' } as unknown as ProbaraOptions['source'] },
        githubEnv,
      );
      expect(mixed).toMatchObject({
        ok: true,
        config: {
          source: {
            commit: 'a1b2c3d',
            buildUrl: 'https://github.com/acme/shop/actions/runs/9',
            ...githubRun,
          },
        },
      });
      expect(mixed.ok && mixed.config.source).not.toHaveProperty('branch');
    });
  });

  describe('invalid values', () => {
    it('reports a boolean variable that is not a boolean, naming the variable', () => {
      expect(
        problemsOf(
          {},
          {
            ...credentials,
            PROBARA_ENABLED: 'maybe',
            PROBARA_CLOSE_RUN: 'sure',
            PROBARA_CREATE_MISSING_CASES: '2',
            PROBARA_DEBUG: 'verbose',
            PROBARA_UPLOAD_ATTACHMENTS: 'all',
          },
        ),
      ).toEqual([
        'PROBARA_ENABLED must be true or false',
        'PROBARA_CREATE_MISSING_CASES must be true or false',
        'PROBARA_CLOSE_RUN must be true or false',
        'PROBARA_DEBUG must be true or false',
        'PROBARA_UPLOAD_ATTACHMENTS must be true or false',
      ]);
    });

    it('reports options of the wrong type instead of throwing', () => {
      const wrong = {
        apiToken: 42,
        projectId: { code: 'SHOP' },
        baseUrl: ['https://app.probara.test'],
        closeRun: 'no',
        debug: 1,
      } as unknown as ProbaraOptions;
      expect(problemsOf(wrong)).toEqual([
        'apiToken must be a string',
        'projectId must be a string',
        'baseUrl must be a string',
        'closeRun must be true or false',
        'debug must be true or false',
      ]);
    });

    it('reports list options that are not lists of strings instead of throwing', () => {
      const run = (value: unknown) => value as string[];
      expect(
        problemsOf({ run: { tags: run('nightly'), configurationUlids: run(RUN_ULID) } }),
      ).toEqual([
        'run.configurationUlids must be a list of strings',
        'run.tags must be a list of strings',
      ]);
      expect(
        problemsOf({ run: { tags: run(['ok', 3]), configurationUlids: run([RUN_ULID, null]) } }),
      ).toEqual([
        'run.configurationUlids must be a list of strings',
        'run.tags must be a list of strings',
      ]);
      expect(configOf({ run: { tags: ['ok'], configurationUlids: [RUN_ULID] } }).run).toEqual(
        expect.objectContaining({ tags: ['ok'], configurationUlids: [RUN_ULID] }),
      );
    });

    it('reports a rootDir or clientName that is not a string instead of throwing', () => {
      expect(
        problemsOf({ rootDir: 1, clientName: { name: 'x' } } as unknown as ProbaraOptions),
      ).toEqual(['rootDir must be a string', 'clientName must be a string']);
    });

    it('reports numbers out of range', () => {
      expect(problemsOf({ chunkSize: 501, timeoutMs: 0, maxRetries: -1 })).toEqual([
        'chunkSize must be an integer from 1 to 500',
        'timeoutMs must be an integer from 1 to 600000',
        'maxRetries must be an integer from 0 to 10',
      ]);
      expect(problemsOf({ chunkSize: 2.5, timeoutMs: Number.NaN, maxRetries: 1.5 })).toHaveLength(
        3,
      );
      expect(problemsOf({ timeoutMs: 600_001, maxRetries: 11 })).toHaveLength(2);
      expect(problemsOf({ timeoutMs: 1.5 })).toEqual([
        'timeoutMs must be an integer from 1 to 600000',
      ]);
      for (const attachmentConcurrency of [0, 9, 1.5]) {
        expect(problemsOf({ attachmentConcurrency })).toEqual([
          'attachmentConcurrency must be an integer from 1 to 8',
        ]);
      }
      expect(configOf({ attachmentConcurrency: 1 }).attachmentConcurrency).toBe(1);
      expect(configOf({ chunkSize: 1 }).chunkSize).toBe(1);
      expect(configOf({ timeoutMs: 600_000, maxRetries: 10 })).toMatchObject({
        timeoutMs: 600_000,
        maxRetries: 10,
      });
    });

    it('reads the status mapping and filter, trimmed, in any case, without blank entries', () => {
      expect(
        configOf(
          {},
          {
            ...credentials,
            PROBARA_STATUS_MAPPING: ' Failed = BLOCKED , skipped=passed ,',
            PROBARA_STATUS_FILTER: 'passed, SKIPPED,,passed',
          },
        ),
      ).toMatchObject({
        statusMapping: { failed: 'blocked', skipped: 'passed' },
        statusFilter: ['passed', 'skipped'],
      });
    });

    it('takes the status mapping and filter options over their variables', () => {
      const env = {
        ...credentials,
        PROBARA_STATUS_MAPPING: 'failed=blocked',
        PROBARA_STATUS_FILTER: 'skipped',
      };
      expect(
        configOf({ statusMapping: { blocked: 'failed' }, statusFilter: ['passed'] }, env),
      ).toMatchObject({ statusMapping: { blocked: 'failed' }, statusFilter: ['passed'] });
      expect(configOf({ statusMapping: {}, statusFilter: [] }, env)).toMatchObject({
        statusMapping: {},
        statusFilter: [],
      });
    });

    it('reports a malformed status mapping or filter variable, never echoing it', () => {
      const problem = (variable: string, value: string) =>
        problemsOf({}, { ...credentials, [variable]: value });
      const mapping =
        'PROBARA_STATUS_MAPPING must be a comma-separated list of <status>=<slug>, each slug one of a result status, such as failed=known_issue';
      for (const value of ['failed', 'failed=', 'failed=known issue', '1st=failed', 'a=b=c']) {
        expect(problem('PROBARA_STATUS_MAPPING', value)).toEqual([mapping]);
      }
      expect(problem('PROBARA_STATUS_MAPPING', 'failed=blocked, FAILED=passed')).toEqual([
        'PROBARA_STATUS_MAPPING maps a status twice',
      ]);
      expect(problem('PROBARA_STATUS_FILTER', 'passed, known issue')).toEqual([
        'PROBARA_STATUS_FILTER holds a value that is not the slug of a result status, such as skipped or known_issue',
      ]);
      expect(problem('PROBARA_STATUS_FILTER', `passed,${TOKEN}!`).join()).not.toContain(TOKEN);
    });

    it('reports status mapping and filter options of the wrong shape instead of throwing', () => {
      const wrong = (options: unknown) => problemsOf(options as ProbaraOptions);
      const mapping =
        "statusMapping must map statuses to the slugs of result statuses, such as { failed: 'known_issue' }";
      const filter =
        "statusFilter must be a list of slugs of result statuses, such as ['skipped', 'known_issue']";
      for (const statusMapping of [
        'failed=blocked',
        ['failed'],
        null,
        { failed: 'Known issue' },
        { failed: 'BLOCKED' },
        { failed: 'a'.repeat(41) },
        { failed: 1 },
        { 'timed out': 'failed' },
      ]) {
        expect(wrong({ statusMapping })).toEqual([mapping]);
      }
      expect(wrong({ statusMapping: { timedOut: 'failed', timedout: 'blocked' } })).toEqual([
        'statusMapping maps a status twice',
      ]);
      for (const statusFilter of ['passed', [1], ['Known issue'], null]) {
        expect(wrong({ statusFilter })).toEqual([filter]);
      }
    });

    it('takes any slug, and the native statuses of a framework in any case', () => {
      const env = {
        ...credentials,
        PROBARA_STATUS_MAPPING: 'timedOut=timeout,invalid=known-issue',
        PROBARA_STATUS_FILTER: 'known-issue',
      };
      const resolved = {
        statusMapping: { timedout: 'timeout', invalid: 'known-issue' },
        statusFilter: ['known-issue'],
      };
      expect(configOf({}, env)).toMatchObject(resolved);
      expect(
        configOf({
          statusMapping: { timedOut: 'timeout', invalid: 'known-issue' },
          statusFilter: ['known-issue'],
        }),
      ).toMatchObject(resolved);
    });

    it('warns about a status on the left of the mapping that nothing is called, without echoing it', () => {
      const names = 'passed, failed, skipped, blocked, invalid, or a name your framework uses';
      expect(
        resolveWith({ statusMapping: { faild: 'blocked', timedOut: 'blocked' } }),
      ).toMatchObject({
        ok: true,
        config: { statusMapping: { faild: 'blocked', timedout: 'blocked' } },
        warnings: [`statusMapping maps a status Probara does not know: use ${names}`],
      });
      expect(
        resolveWith({}, { ...credentials, PROBARA_STATUS_MAPPING: 'faild=blocked' }).warnings,
      ).toEqual([`PROBARA_STATUS_MAPPING maps a status Probara does not know: use ${names}`]);
      expect(
        resolveWith({ statusMapping: { expected_failure: 'passed', error: 'blocked' } }).warnings,
      ).toEqual([]);
    });

    it('never echoes the token in a reason, problem or warning', () => {
      const misplaced = resolveWith({
        baseUrl: `ftp://${TOKEN}`,
        run: { ulid: TOKEN },
        suiteUlid: TOKEN,
      });
      expect(misplaced).toMatchObject({ ok: false, disabled: false });
      expect(!misplaced.ok && !misplaced.disabled && misplaced.problems).toHaveLength(3);
      const messages = [
        misplaced,
        resolveWith({ projectId: TOKEN }, { PROBARA_API_TOKEN: undefined }),
        resolveWith({ source: { commit: `${TOKEN} x`, buildUrl: TOKEN } }),
        resolveWith(
          {},
          { ...credentials, PROBARA_ENABLED: TOKEN, PROBARA_CONFIGURATION_ULIDS: TOKEN },
        ),
        resolveWith({ enabled: false, apiToken: TOKEN }),
      ].map((resolution) => JSON.stringify({ ...resolution, config: undefined }));
      for (const message of messages) expect(message).not.toContain(TOKEN);
    });
  });
});

describe('reportIntoCreatedRun', () => {
  it('reports into the created run and closes it, without warning about its settings', () => {
    const options = reportIntoCreatedRun(
      { run: { name: 'Nightly', tags: ['e2e'] }, projects: ['WEB'] },
      RUN_ULID,
    );
    const resolution = resolveConfig(
      options,
      { ...credentials, PROBARA_RUN_DESCRIPTION: 'Mine' },
      { now },
    );
    expect(resolution).toMatchObject({
      ok: true,
      config: {
        run: { ulid: RUN_ULID },
        closeRun: true,
        projects: [{ projectId: 'WEB', run: { name: 'Nightly' } }],
      },
      warnings: [],
    });
  });

  it('keeps closeRun when it is set', () => {
    const resolution = resolveConfig(
      reportIntoCreatedRun({ closeRun: false }, RUN_ULID),
      credentials,
      { now },
    );
    expect(resolution.ok && resolution.config.closeRun).toBe(false);
  });

  it('leaves a reused run open as before', () => {
    const resolution = resolveConfig({ run: { ulid: RUN_ULID } }, credentials, { now });
    expect(resolution.ok && resolution.config.closeRun).toBe(false);
  });
});

describe('reuseRuns', () => {
  const WEB_RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2W5';
  const API_RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2W6';

  /** How core resolves the options `reuseRuns` gives, in the environment they carry. */
  function resolvedWith(options: ProbaraOptions & { env: Env }, runs: Record<string, string>) {
    const reused = reuseRuns(options, runs);
    return resolveConfig(reused, reused.env, { now });
  }

  it('reuses the run of every project, without the settings of a new run nor a warning about them', () => {
    const resolution = resolvedWith(
      {
        run: { name: 'Local', tags: ['watch'] },
        env: { ...credentials, PROBARA_RUN_DESCRIPTION: 'Mine', PROBARA_MILESTONE: 'M-3' },
      },
      { SHOP: RUN_ULID },
    );
    expect(resolution).toMatchObject({
      ok: true,
      config: { run: { ulid: RUN_ULID } },
      warnings: [],
    });
  });

  it('keeps reusing the run of PROBARA_RUN_ULID, which it moves into the runs by project', () => {
    const reused = reuseRuns(
      { projects: ['WEB'], env: { ...credentials, PROBARA_RUN_ULID: RUN_ULID } },
      { WEB: WEB_RUN },
    );
    expect(reused.env).not.toHaveProperty('PROBARA_RUN_ULID');
    expect(resolveConfig(reused, reused.env, { now })).toMatchObject({
      ok: true,
      config: { run: { ulid: RUN_ULID }, projects: [{ projectId: 'WEB', run: { ulid: WEB_RUN } }] },
    });
  });

  it('reuses the runs it is given and those configured, and creates the others as configured', () => {
    const resolution = resolvedWith(
      {
        projects: ['WEB', 'API'],
        run: { name: 'Local' },
        env: { ...credentials, PROBARA_RUN_ULIDS: `API=${API_RUN}` },
      },
      { SHOP: RUN_ULID },
    );
    expect(resolution.ok && resolution.config.run).toEqual({ ulid: RUN_ULID });
    expect(resolution.ok && resolution.config.projects.map((project) => project.run)).toEqual([
      expect.objectContaining({ name: 'Local' }),
      { ulid: API_RUN },
    ]);

    const later = resolvedWith(
      { projects: ['WEB'], run: { ulid: RUN_ULID }, env: credentials },
      { WEB: WEB_RUN },
    );
    expect(later).toMatchObject({
      ok: true,
      config: { run: { ulid: RUN_ULID }, projects: [{ run: { ulid: WEB_RUN } }] },
      warnings: [],
    });
  });

  it('says nothing about the projects the session has no run of yet, nor the settings of their new runs', () => {
    const options = {
      projects: ['WEB'],
      run: { name: 'Local' },
      env: { ...credentials, PROBARA_MILESTONE: 'M-3' },
    };
    const shop = resolvedWith(options, { SHOP: RUN_ULID });
    expect(shop).toMatchObject({
      ok: true,
      config: { run: { ulid: RUN_ULID }, projects: [{ run: { name: 'Local' } }] },
      warnings: [],
    });
    const web = resolvedWith(options, { WEB: WEB_RUN });
    expect(web).toMatchObject({
      ok: true,
      config: { projects: [{ run: { ulid: WEB_RUN } }] },
    });
    expect(web.ok && web.warnings.filter((line) => line.includes('run.ulids'))).toEqual([]);
    // Configured by the user, the same runs are worth the warnings.
    const configured = resolveConfig(
      { ...options, run: { name: 'Local', ulids: { SHOP: RUN_ULID } } },
      options.env,
      { now },
    );
    expect(configured.ok && configured.warnings).toEqual([
      expect.stringContaining('The run of SHOP is reused (run.ulids), but WEB has no run'),
      'Ignored milestone: a reused run (run.ulid) keeps its own',
    ]);
  });

  it('leaves options it cannot resolve as they are', () => {
    const off = { enabled: false, env: credentials };
    expect(reuseRuns(off, { SHOP: RUN_ULID })).toBe(off);
    const wrong = { projects: ['web'], env: credentials };
    expect(reuseRuns(wrong, { SHOP: RUN_ULID })).toBe(wrong);
  });
});

describe('applyStatusRules', () => {
  const rules = {
    statusMapping: { failed: 'blocked', skipped: 'passed' },
    statusFilter: ['passed'],
  } as const;

  it('maps the status first, then says whether the filter leaves it out', () => {
    expect(applyStatusRules('failed', rules)).toEqual({ status: 'blocked', filtered: false });
    expect(applyStatusRules('skipped', rules)).toEqual({ status: 'passed', filtered: true });
    expect(applyStatusRules('passed', rules)).toEqual({ status: 'passed', filtered: true });
    expect(applyStatusRules('blocked', rules)).toEqual({ status: 'blocked', filtered: false });
  });

  it('takes the status of the test, else the mapping of the native status, else of the generic one', () => {
    const mapping = { failed: 'blocked', timedout: 'timeout', passed: 'verified' };
    const of = (native: { nativeStatus?: string; ownStatus?: string }) =>
      applyStatusRules('failed', { statusMapping: mapping, statusFilter: ['timeout'] }, native);
    expect(of({ nativeStatus: 'timedOut' })).toEqual({ status: 'timeout', filtered: true });
    expect(of({ nativeStatus: 'crashed' })).toEqual({ status: 'blocked', filtered: false });
    expect(of({ nativeStatus: 'passed' })).toEqual({ status: 'blocked', filtered: false });
    expect(of({ nativeStatus: 'timedOut', ownStatus: 'known_issue' })).toEqual({
      status: 'known_issue',
      filtered: false,
    });
  });

  it('keeps every status as it is without rules', () => {
    expect(applyStatusRules('failed', { statusMapping: {}, statusFilter: [] })).toEqual({
      status: 'failed',
      filtered: false,
    });
  });
});

describe('assignFailedTo', () => {
  const emails = Array.from({ length: 21 }, (_, index) => `member${index}@example.com`);

  it('is unset by default, and with an empty list or a blank variable', () => {
    expect(configOf()).not.toHaveProperty('assignFailedTo');
    expect(configOf({ assignFailedTo: [] })).not.toHaveProperty('assignFailedTo');
    expect(configOf({}, { ...credentials, PROBARA_ASSIGN_FAILED_TO: ' , ' })).not.toHaveProperty(
      'assignFailedTo',
    );
  });

  it('takes the emails of the option over PROBARA_ASSIGN_FAILED_TO: trimmed, once each ignoring case', () => {
    expect(
      configOf(
        { assignFailedTo: [' ana@example.com ', 'Ana@Example.com', 'bo@example.com', ' '] },
        { ...credentials, PROBARA_ASSIGN_FAILED_TO: 'cy@example.com' },
      ).assignFailedTo,
    ).toEqual(['ana@example.com', 'bo@example.com']);
    expect(
      configOf(
        {},
        { ...credentials, PROBARA_ASSIGN_FAILED_TO: ' cy@example.com, ,dee@example.com ' },
      ).assignFailedTo,
    ).toEqual(['cy@example.com', 'dee@example.com']);
    expect(configOf({ assignFailedTo: emails.slice(0, 20) }).assignFailedTo).toHaveLength(20);
  });

  it('is a problem, naming the setting and never an email, when an email is invalid or there are more than 20', () => {
    expect(problemsOf({ assignFailedTo: ['ana@example.com', 'bo'] })).toEqual([
      'assignFailedTo holds a value that is not an email',
    ]);
    expect(problemsOf({}, { ...credentials, PROBARA_ASSIGN_FAILED_TO: 'ana@example' })).toEqual([
      'PROBARA_ASSIGN_FAILED_TO holds a value that is not an email',
    ]);
    expect(problemsOf({ assignFailedTo: emails })).toEqual([
      'assignFailedTo holds more than 20 emails',
    ]);
    expect(problemsOf({ assignFailedTo: 'ana@example.com' as unknown as string[] })).toEqual([
      'assignFailedTo must be a list of strings',
    ]);
  });
});

describe('resolveBooleanSetting', () => {
  const variable = 'PROBARA_CAPTURE_OUTPUT';

  it('takes the option over its variable', () => {
    expect(resolveBooleanSetting(true, 'captureOutput', variable, { [variable]: 'false' })).toEqual(
      {
        value: true,
      },
    );
    expect(resolveBooleanSetting(false, 'captureOutput', variable, { [variable]: 'on' })).toEqual({
      value: false,
    });
  });

  it('reads the variable like core does, in any case and trimmed, when the option is unset', () => {
    expect(
      resolveBooleanSetting(undefined, 'captureOutput', variable, { [variable]: ' YES ' }),
    ).toEqual({
      value: true,
    });
    expect(
      resolveBooleanSetting(undefined, 'captureOutput', variable, { [variable]: '0' }),
    ).toEqual({
      value: false,
    });
  });

  it('has no value when neither is set, or the variable is blank', () => {
    expect(resolveBooleanSetting(undefined, 'captureOutput', variable, {})).toEqual({});
    expect(
      resolveBooleanSetting(undefined, 'captureOutput', variable, { [variable]: ' ' }),
    ).toEqual({});
  });

  it('names the variable or the option that is not a boolean, never echoing its value', () => {
    expect(
      resolveBooleanSetting(undefined, 'captureOutput', variable, { [variable]: 'verbose' }),
    ).toEqual({
      problem: 'PROBARA_CAPTURE_OUTPUT must be true or false',
    });
    expect(resolveBooleanSetting('yes', 'captureOutput', variable, {})).toEqual({
      problem: 'captureOutput must be true or false',
    });
  });
});

describe('resolveUrlTemplateSetting', () => {
  const variable = 'PROBARA_ISSUE_URL_TEMPLATE';
  const resolve = (option: unknown, env: Env = {}) =>
    resolveUrlTemplateSetting(option, 'issueUrlTemplate', variable, env);

  it('takes the option, trimmed, over its variable, else the variable', () => {
    expect(
      resolve(' https://jira.example.com/browse/%s ', { [variable]: 'https://x.io/%s' }),
    ).toEqual({ value: 'https://jira.example.com/browse/%s' });
    expect(resolve(undefined, { [variable]: ' https://tracker.example.com/?id=%s ' })).toEqual({
      value: 'https://tracker.example.com/?id=%s',
    });
    expect(resolve(undefined, { [variable]: ' ' })).toEqual({});
    expect(resolve(' ')).toEqual({});
  });

  it('names the setting at fault, never its value, when it is not an http(s) URL with %s', () => {
    const rule = 'must be an http(s) URL with %s where the issue id goes';
    expect(resolve('https://jira.example.com/browse/')).toEqual({
      problem: `issueUrlTemplate ${rule}`,
    });
    expect(resolve(undefined, { [variable]: 'javascript:alert("%s")' })).toEqual({
      problem: `${variable} ${rule}`,
    });
    expect(resolve('/browse/%s')).toEqual({ problem: `issueUrlTemplate ${rule}` });
    expect(resolve('http:jira.example.com/browse/%s')).toEqual({
      problem: `issueUrlTemplate ${rule}`,
    });
    expect(resolve(undefined, { [variable]: 'https:/jira.example.com/browse/%s' })).toEqual({
      problem: `${variable} ${rule}`,
    });
    expect(resolve(42)).toEqual({ problem: 'issueUrlTemplate must be a string' });
  });
});

describe('runUlidOf', () => {
  it('reads run.ulid, then PROBARA_RUN_ULID, trimmed and uppercased', () => {
    const lower = RUN_ULID.toLowerCase();
    expect(runUlidOf({ ulid: ` ${lower} ` }, { PROBARA_RUN_ULID: ENV_ULID })).toBe(RUN_ULID);
    expect(runUlidOf(undefined, { PROBARA_RUN_ULID: ` ${lower}` })).toBe(RUN_ULID);
    expect(runUlidOf({ ulid: ' ' }, { PROBARA_RUN_ULID: '' })).toBe('');
  });
});

describe('resolveTextSetting', () => {
  it('takes the option, else its variable, trimmed, with blank as unset', () => {
    const env = { PROBARA_SNAP_NONCE: ' nightly-7 ' };

    expect(resolveTextSetting(' mine ', 'snapNonce', 'PROBARA_SNAP_NONCE', env)).toEqual({
      value: 'mine',
    });
    expect(resolveTextSetting(undefined, 'snapNonce', 'PROBARA_SNAP_NONCE', env)).toEqual({
      value: 'nightly-7',
    });
    expect(resolveTextSetting('  ', 'snapNonce', 'PROBARA_SNAP_NONCE', env)).toEqual({
      value: 'nightly-7',
    });
    expect(resolveTextSetting(undefined, 'snapNonce', 'PROBARA_SNAP_NONCE', {})).toEqual({});
  });

  it('names an option that is not a string, never its value', () => {
    expect(resolveTextSetting(42, 'snapNonce', 'PROBARA_SNAP_NONCE', {})).toEqual({
      problem: 'snapNonce must be a string',
    });
  });
});
