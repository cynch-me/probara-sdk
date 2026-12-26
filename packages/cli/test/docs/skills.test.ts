/**
 * The agent skills of `skills/` are true: their frontmatter is valid, and every package, option, command,
 * flag and variable they name is in the code, every MCP call one the server takes. A code span with a
 * word nothing here knows fails, so a renamed option or operation is not missed.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { checkSnapOptions } from '@probara/core';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { brokenLinks } from '@probara/test-support/docs/links';
import { optionsOf, variablesInSource } from '@probara/test-support/docs/options';
import { mentionsProbara, probaraArgs } from '@probara/test-support/docs/shell';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COMMAND_HELP } from '../../src/help.js';
import { OPTIONS, parseCommandLine, type CommandName } from '../../src/options.js';
import { TOKEN } from '../support/run-cli.js';
import { COMMAND_LANGUAGES, createWorkspace, runBlock } from './harness.js';
import { fencedBlocks, linksOf, read, REPO_DIR, shown, withoutFences } from './markdown.js';

const SKILLS_DIR = join(REPO_DIR, 'skills');
const NAMES = [
  'probara-snap-automations',
  'probara-snap-flaky',
  'probara-snap-review',
  'probara-snap-setup',
];
const SKILLS = NAMES.map((name) => ({ name, file: join(SKILLS_DIR, name, 'SKILL.md') }));
const MAX_LINES = 150;

const READ = 'run_read_operation';
const WRITE = 'run_write_operation';
const DELETE = 'run_delete_operation';

/** Copied from apps/worker/src/mcp/tools/snap.ts and snap-automations.ts of Probara: each operation, its run tool and its inputs (* required). */
const MCP_OPERATIONS: Readonly<Record<string, readonly [tool: string, inputs: string]>> = {
  get_snap_settings: [READ, 'project_id*'],
  update_snap_settings: [
    WRITE,
    'project_id* defaultBaseBranch autoApprovedBranches autoApprovalEnabled githubOidcEnabled tokenlessEnabled diff ignoreEnabled autoIgnoreOccurrences awaitingReviewStatus summaryStatus pullRequestComments badgeEnabled gitlabRepository idempotency_key',
  ],
  get_snap_build: [READ, 'project_id* build_ulid*'],
  list_snap_builds: [
    READ,
    'project_id* page pageSize q type mode status review branch name commit run_ulid ci_nonce needs_review subset tokenless pull_request_number',
  ],
  list_snap_build_diffs: [
    READ,
    'project_id* build_ulid* limit cursor comments status needs_review approved_before',
  ],
  get_snap_build_impact: [READ, 'project_id* build_ulid*'],
  get_snap_screenshot_text: [READ, 'project_id* build_ulid* screenshot_ulid*'],
  get_snap_diff_files: [READ, 'project_id* build_ulid* diff_ulid*'],
  get_snap_diff_insights: [READ, 'project_id* build_ulid* diff_ulid*'],
  list_snap_reviews: [READ, 'project_id* build_ulid* page pageSize'],
  list_snap_build_comments: [READ, 'project_id* build_ulid* limit cursor sort'],
  list_snap_diff_comments: [READ, 'project_id* build_ulid* diff_ulid* limit cursor sort'],
  add_snap_diff_comment: [
    WRITE,
    'project_id* build_ulid* diff_ulid* body bodyDocument parentUlid anchor idempotency_key',
  ],
  review_snap_build: [
    WRITE,
    'project_id* build_ulid* decision* diff_ulids approved_before idempotency_key',
  ],
  submit_snap_review: [
    WRITE,
    'project_id* build_ulid* event* body bodyDocument decisions comments idempotency_key',
  ],
  request_snap_reviewers: [WRITE, 'project_id* build_ulid* userUlids* idempotency_key'],
  list_snap_tests: [READ, 'project_id* page pageSize q period buildName status state sort dir'],
  get_snap_test: [READ, 'project_id* test_key* period'],
  list_snap_test_changes: [READ, 'project_id* test_key* period cursor ignored'],
  add_snap_test_comment: [
    WRITE,
    'project_id* test_key* body bodyDocument parentUlid idempotency_key',
  ],
  resolve_snap_test: [WRITE, 'project_id* test_key* commit pull_request_number idempotency_key'],
  unresolve_snap_test: [WRITE, 'project_id* test_key* idempotency_key'],
  list_snap_ignored_changes: [READ, 'project_id* page pageSize q sort dir'],
  ignore_snap_change: [WRITE, 'project_id* test_key* fingerprint* idempotency_key'],
  remove_snap_ignored_change: [
    DELETE,
    'project_id* ignored_change_ulid* idempotency_key confirm_token',
  ],
  list_snap_automations: [READ, 'project_id*'],
  get_snap_automation: [READ, 'project_id* automation_ulid*'],
  list_snap_automation_recipes: [READ, 'project_id*'],
  get_snap_automation_targets: [READ, 'project_id*'],
  list_snap_automation_runs: [READ, 'project_id* automation_ulid* limit cursor'],
  create_snap_automation: [WRITE, 'project_id* name* enabled* trigger* steps* idempotency_key'],
  replace_snap_automation: [
    WRITE,
    'project_id* automation_ulid* name* enabled* trigger* steps* idempotency_key',
  ],
  set_snap_automation_enabled: [WRITE, 'project_id* automation_ulid* enabled* idempotency_key'],
  test_snap_automation: [WRITE, 'project_id* name event* action* idempotency_key'],
  delete_snap_automation: [DELETE, 'project_id* automation_ulid* idempotency_key confirm_token'],
  list_slack_channels: [READ, 'org_id*'],
};

/** The tools a client calls by name, and the ones that find and run operations. */
const MCP_TOOLS = [
  'get_project_context',
  'search_operations',
  'describe_operation',
  READ,
  WRITE,
  DELETE,
];

/** Fields and values of the answers of those operations, and of the inputs that take an object. */
const MCP_WORDS =
  'ulid jobStatus pending progress complete error expired errorCode conclusion no-changes changes-detected ' +
  'type reference check orphan skipped reviewStatus accepted rejected ignored unreviewed baselineVerdict waiting ' +
  'subset tokenless commit headCommit branch pullRequest pullRequestNumber screenshotCount diffCounts testReport url ' +
  'status added removed changed unchanged failure retried-failure score canBeIgnored insights occurrences metrics ' +
  'flakiness stability consistency uniqueChanges changes total layoutShift retryPassed base compare buildUlid kind ' +
  'image text aria nextCursor truncated maskAvailable maskUrl retry fingerprint testKey displayId state flaky stable resolved regressed ' +
  'lastSeenDiff ignoredChangeUlid automatic period approve reject comment decision diffUlid side point area lines ' +
  'x y width height from to 7d 30d 90d not_found conflict forbidden confirmation_required';

/** Events, conditions, steps, actions and run states of packages/shared/src/api/snap-automations.ts. */
const AUTOMATION_WORDS =
  'snap_build.completed snap_build.reviewed snap_test.regressed schedule when match all any conditions negate ' +
  'includeTokenless frequency time timeZone build_conclusion build_name build_branch build_mode build_type merge_queue ' +
  'screenshot_count more_than fewer_than review_state review_by test_name not-flaky delay branch wait_for_review ' +
  'minutes timeoutMinutes approved timedOut paths otherwise id slack_message teams_message discord_message webhook ' +
  'request_review email channelId channelName integrationUlid webhookUlid userUlids addresses note canReview ' +
  'projects.manage integrations.manage items lastRun nextRunAt state reason actions running succeeded failed cancelled ' +
  'delivered refused no_activity newer_build awaiting_confirmation channel_not_found nothing_to_do test steps path outcome';

/** Words of other tools: GitHub Actions, the test frameworks and HTTP. */
const OTHER_WORDS =
  'await page id-token write pull_request_target ' + 'aria-busy cy.probaraSnap disabled Fixes';

/** The files `probara snap download --diffs` writes for a screenshot named `cart`. */
const EXAMPLE_FILES = ['cart.base.png', 'cart.png', 'cart.diff.png'];
const OTHER_FLAGS = [
  '--shard',
  '--last-failed',
  '--only-changed',
  '--disable-lcd-text',
  '--font-render-hinting=none',
];

const PACKAGES_DIR = join(REPO_DIR, 'packages');
const inPackage = (name: string, ...path: string[]) => join(PACKAGES_DIR, name, ...path);

function optionNames(): string[] {
  const interfaces = [
    ['core', 'SnapStabilizeSteps', 'snap-options.ts'],
    ['playwright-reporter', 'ProbaraSnapOptions', 'snap-capture.ts'],
    ['playwright-reporter', 'ProbaraPlaywrightOptions', 'options.ts'],
    ['vitest-reporter', 'ProbaraSnapOptions', 'browser-snap.ts'],
    ['cypress-reporter', 'ProbaraSnapOptions', 'support-snap.ts'],
    ['storybook', 'ProbaraStoryParameters', 'parameters.ts'],
    ['storybook', 'ProbaraStorybookOptions', 'vitest.ts'],
  ] as const;
  return interfaces.flatMap(([name, type, file]) =>
    optionsOf(inPackage(name), type, file).map((option) => option.name),
  );
}

/** What the entry points of the packages export for a user to call. */
const HELPERS: Readonly<Record<string, string>> = {
  probaraSnap: 'playwright-reporter/src/index.ts',
  probaraAriaSnapshot: 'playwright-reporter/src/index.ts',
  probaraTextSnapshot: 'vitest-reporter/src/index.ts',
  probaraNodeEvents: 'cypress-reporter/src/setup.ts',
  probaraStorybook: 'storybook/src/vitest.ts',
};

const DIFF_PRESETS = ['strict', 'sensitive', 'standard', 'tolerant', 'relaxed'];

const operationInputs = (name: string) => (MCP_OPERATIONS[name]?.[1] ?? '').split(' ');
const bare = (input: string) => input.replace('*', '');

let vocabulary: ReadonlySet<string> = new Set();
let variables: ReadonlySet<string> = new Set();

beforeAll(() => {
  vocabulary = new Set([
    'true',
    'false',
    ...DIFF_PRESETS,
    ...optionNames(),
    ...Object.keys(HELPERS),
    ...MCP_TOOLS,
    ...Object.keys(MCP_OPERATIONS),
    ...Object.keys(MCP_OPERATIONS).flatMap((name) => operationInputs(name).map(bare)),
    ...MCP_WORDS.split(' '),
    ...AUTOMATION_WORDS.split(' '),
    ...OTHER_WORDS.split(' '),
    ...EXAMPLE_FILES,
    ...NAMES,
  ]);
  variables = new Set(
    ['core', 'cli', 'playwright-reporter'].flatMap((name) =>
      variablesInSource([inPackage(name, 'src')]),
    ),
  );
});

/** A YAML scalar on one line: quoted either way, or plain when nothing in it needs quotes. */
function scalarOf(value: string): string {
  if (value.startsWith('"')) return JSON.parse(value) as string;
  const single = /^'((?:[^']|'')*)'$/.exec(value)?.[1];
  if (single !== undefined) return single.replaceAll("''", "'");
  if (/: | #|^[[{>|&*!%@`']/.test(value)) throw new Error(`needs quotes: ${value}`);
  return value;
}

/** Every `key: value` of a frontmatter, one level of nesting as `parent.key`. */
function frontmatterOf(text: string): Record<string, string> {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
  if (block === undefined) throw new Error('no frontmatter');
  const fields: Record<string, string> = {};
  let parent = '';
  for (const line of block.split('\n')) {
    const match = /^( {2})?([a-z]+):(?: (.+))?$/.exec(line);
    if (match === null) throw new Error(`not a field: ${line}`);
    const [, indent, key = '', value] = match;
    if (value === undefined) {
      parent = key;
      continue;
    }
    fields[indent === undefined ? key : `${parent}.${key}`] = scalarOf(value);
  }
  return fields;
}

function commandOf(args: readonly string[]): CommandName | undefined {
  return (Object.keys(COMMAND_HELP) as CommandName[]).find((command) =>
    command.split(' ').every((word, index) => args[index] === word),
  );
}

/** Whether `@probara/<name>/<subpath>` is an entry point of a package that is published. */
function isEntryPoint(specifier: string): boolean {
  const [, name = '', ...subpath] = specifier.split('/');
  const manifest = inPackage(name, 'package.json');
  if (!existsSync(manifest)) return false;
  const { private: isPrivate, exports } = JSON.parse(readFileSync(manifest, 'utf8')) as {
    private?: boolean;
    exports?: Record<string, unknown>;
  };
  if (isPrivate === true) return false;
  return subpath.length === 0 || Object.hasOwn(exports ?? {}, ['.', ...subpath].join('/'));
}

/** What a span of inline code names that nothing knows. */
function unknownIn(span: string): string[] {
  const args = probaraArgs(span.split(' '));
  if (args !== undefined && args.length > 0) {
    const command = commandOf(args);
    if (command === undefined) return [span];
    try {
      parseCommandLine(command, args.slice(command.split(' ').length));
      return [];
    } catch (error) {
      return [`${span}: ${String(error)}`];
    }
  }
  const words = span
    .replace(/'[^']*'|"[^"]*"/g, ' ')
    .replace(/https:\/\/\S+|\bSHOP(?:-SN\d+)?\b/g, ' ')
    .replace(/@probara\/[\w/-]+|\bPROBARA_[A-Z_]+|\bdata-probara-snap[a-z-]*/g, ' ')
    .match(/--[a-z][\w=-]*|[A-Za-z][\w.-]*|\b\d+d\b/g);
  return (words ?? []).filter((word) =>
    word.startsWith('--')
      ? !OPTIONS.some(({ name }) => word === `--${name}`) && !OTHER_FLAGS.includes(word)
      : !vocabulary.has(word),
  );
}

const inlineCode = (text: string) =>
  [...withoutFences(text).matchAll(/`([^`\n]+)`/g)].map(([, span = '']) => span);

describe('the skills', () => {
  it('are the folders of skills/, each with its SKILL.md', () => {
    expect(readdirSync(SKILLS_DIR).sort()).toEqual(NAMES);
    expect(SKILLS.filter(({ file }) => !existsSync(file))).toEqual([]);
  });

  it('are in the README of the repository, with the command that installs them', () => {
    const readme = read(join(REPO_DIR, 'README.md'));
    expect(readme.includes('npx skills add cynch-me/probara-sdk')).toBe(true);
    const linked = linksOf(readme).map(({ target }) => target);
    expect(linked).toEqual(expect.arrayContaining(NAMES.map((name) => `skills/${name}/SKILL.md`)));
  });
});

describe.each(SKILLS)('$name', ({ name, file }) => {
  const text = read(file);

  it('has a valid frontmatter: its own name, a description that fits, a license', () => {
    const fields = frontmatterOf(text);
    expect(fields.name).toBe(name);
    expect(fields.description).toMatch(/^Trigger: .+\. .+\.$/);
    expect(fields.description?.length).toBeLessThanOrEqual(250);
    expect(fields.license).toBe('Apache-2.0');
    expect(fields['metadata.version']).toMatch(/^\d+\.\d+$/);
  });

  it(`is shorter than ${MAX_LINES} lines`, () => {
    expect(text).not.toBe('');
    expect(text.trimEnd().split('\n').length).toBeLessThan(MAX_LINES);
  });

  it('links to what exists, by URL: an installed skill has no repository around it', () => {
    const links = linksOf(text);
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter(({ target }) => !target.startsWith('https://'))).toEqual([]);
    expect(brokenLinks(file)).toEqual([]);
  });

  it('names packages, variables and attributes that exist', () => {
    const packages = text.match(/@probara\/[a-z-]+(?:\/[a-z-]+)*/g) ?? [];
    expect(packages.length).toBeGreaterThan(0);
    expect(packages.filter((specifier) => !isEntryPoint(specifier))).toEqual([]);

    const named = text.match(/\bPROBARA_[A-Z_]+/g) ?? [];
    expect(named.filter((variable) => !variables.has(variable))).toEqual([]);

    const page = ['snap-page.ts', 'snap-transport.ts']
      .map((source) => read(inPackage('core', 'src', source)))
      .join('\n');
    const attributes = text.match(/\bdata-probara-snap[a-z-]*(?:="[a-z]+")?/g) ?? [];
    expect(attributes.filter((attribute) => !page.includes(attribute))).toEqual([]);
  });

  it('names only options, commands, flags, operations and fields that exist', () => {
    const spans = inlineCode(text);
    expect(spans.length).toBeGreaterThan(0);
    expect(spans.flatMap(unknownIn)).toEqual([]);
  });

  it('shows diff values Probara Snap takes', () => {
    for (const [, diff] of text.matchAll(/\bdiff: '([a-z]+)'/g)) {
      expect(() => {
        checkSnapOptions({ diff } as Parameters<typeof checkSnapOptions>[0]);
      }).not.toThrow();
    }
  });
});

describe('the helpers the skills name', () => {
  it.each(Object.entries(HELPERS))('%s is exported by %s', (helper, entry) => {
    expect(readFileSync(join(PACKAGES_DIR, entry), 'utf8')).toMatch(
      new RegExp(`export (?:(?:async )?function ${helper}\\b|(?:const )?\\{[^}]*\\b${helper}\\b)`),
    );
  });
});

describe('the MCP calls of the skills, against the list kept here from apps/worker/src/mcp/tools/snap.ts', () => {
  const calls = SKILLS.flatMap(({ file }) =>
    fencedBlocks(read(file))
      .filter(({ lang }) => lang === 'json')
      .map(({ content, line }) => [`${shown(file)}:${line}`, content] as const),
  );

  it('are shown by the skills that drive the server', () => {
    expect(calls.length).toBeGreaterThan(0);
  });

  it.each(calls)('%s names an operation, its run tool, and only its inputs', (_where, content) => {
    const call = JSON.parse(content) as {
      name: string;
      arguments: { operation: string; arguments: Record<string, unknown> };
    };
    const { operation, arguments: given } = call.arguments;
    expect(Object.keys(MCP_OPERATIONS)).toContain(operation);
    expect(call.name).toBe(MCP_OPERATIONS[operation]?.[0]);
    const inputs = operationInputs(operation);
    expect(inputs.map(bare)).toEqual(expect.arrayContaining(Object.keys(given)));
    expect(Object.keys(given)).toEqual(
      expect.arrayContaining(inputs.filter((input) => input.endsWith('*')).map(bare)),
    );
  });
});

describe('the command lines of the skills', () => {
  const blocks = SKILLS.flatMap(({ file }) =>
    fencedBlocks(read(file))
      .filter(({ lang }) => COMMAND_LANGUAGES.has(lang))
      .filter(({ content }) => content.split('\n').some(mentionsProbara))
      .map((block) => [`${shown(file)}:${block.line}`, block] as const),
  );
  let workspace: string;
  let fake: FakeProbara;

  beforeAll(async () => {
    workspace = await createWorkspace();
  });

  afterAll(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  beforeEach(async () => {
    fake = await startFakeProbara({ token: TOKEN });
  });

  afterEach(async () => {
    await fake.close();
  });

  it('are in the skills that use the CLI', () => {
    expect(blocks.length).toBeGreaterThan(0);
  });

  it.each(blocks)('%s runs and exits as documented', async (_where, block) => {
    const invocations = await runBlock(block, { cwd: workspace, fake });
    expect(invocations.length).toBeGreaterThan(0);
    for (const { text, exitCode, expected, output } of invocations) {
      expect({ text, exitCode }, output).toEqual({ text, exitCode: expected });
    }
  });
});
