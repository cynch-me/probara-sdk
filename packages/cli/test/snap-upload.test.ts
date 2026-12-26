import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  githubOidcEnv,
  type FakeSnapJob,
  startFakeProbara,
  type FakeProbara,
} from '@probara/test-support/fake-probara';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { optionsOf } from '../src/options.js';
import { VERSION } from '../src/version.js';
import { configuredEnv, runCli, TOKEN, type CliRun } from './support/run-cli.js';

const COMMIT = 'a'.repeat(40);
const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2X9';

/** Outside any git checkout, so no build reads the parent commits of this repository. */
const workspace = mkdtempSync(join(tmpdir(), 'probara-cli-snap-upload-'));

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

/** A PNG signature and a byte that makes each file another one. */
function png(seed: number): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]);
}

function writeFiles(dir: string, files: Record<string, Uint8Array | string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(workspace, dir, path, '..'), { recursive: true });
    writeFileSync(join(workspace, dir, path), content);
  }
}

writeFiles('stories', {
  'checkout/cart.png': png(1),
  'button/primary.png': png(2),
  'home.png': png(3),
  'notes.txt': 'not a screenshot',
  'button/primary.png.json': '{}',
  'archive.bin': 'not a screenshot',
});
writeFiles('empty', { 'readme.md': 'no screenshot here' });

let fake: FakeProbara;

beforeEach(async () => {
  fake = await startFakeProbara({ token: TOKEN });
});

afterEach(async () => {
  await fake.close();
});

function env(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return configuredEnv(fake.baseUrl, {
    PROBARA_COMMIT: COMMIT,
    PROBARA_BRANCH: 'feat/cart',
    ...extra,
  });
}

async function probara(args: readonly string[], variables = env()): Promise<CliRun> {
  const run = await runCli(args, { env: variables, cwd: workspace });
  expect(run.stdout).not.toContain(TOKEN);
  expect(run.stderr).not.toContain(TOKEN);
  return run;
}

function created(): Record<string, unknown>[] {
  return fake.requestsTo('snapCreateBuild').map(({ body }) => body as Record<string, unknown>);
}

describe('probara snap upload', () => {
  it('sends every .png under the directory, named by its path without .png, sorted', async () => {
    const result = await probara(['snap', 'upload', 'stories']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
    const [build] = fake.snapBuilds();
    expect(result.stderr).toContain(
      `[probara] Sent 3 screenshots to the Snap build #1 (3 new files): ${fake.baseUrl}/projects/PRB/snap/${build?.ulid ?? ''}`,
    );
    expect(build?.screenshots.map((screenshot) => screenshot['name'])).toEqual([
      'button/primary',
      'checkout/cart',
      'home',
    ]);
    expect(created()).toMatchObject([{ commit: COMMIT, branch: 'feat/cart' }]);
    expect(created()[0]).not.toHaveProperty('ciNonce');
  });

  it('gives every screenshot the browser, the viewport and the color mode of the flags', async () => {
    const result = await probara([
      'snap',
      'upload',
      'stories/checkout',
      '--browser',
      'chromium',
      '--viewport',
      '1280x720',
      '--color-mode',
      'dark',
    ]);

    expect(result.exitCode).toBe(0);
    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([
      {
        name: 'cart',
        browser: 'chromium',
        viewport: { width: 1280, height: 720 },
        colorMode: 'dark',
      },
    ]);
  });

  it('names the CLI and its version as the package that uploads every screenshot', async () => {
    const result = await probara(['snap', 'upload', 'stories/checkout']);

    expect(result.exitCode).toBe(0);
    expect(fake.snapBuilds()[0]?.screenshots).toEqual([
      {
        name: 'cart',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        sdk: { name: '@probara/cli', version: VERSION },
      },
    ]);
  });

  it('sends the build options: its name, a shard and its nonce, a split run, the run', async () => {
    fake.seedRun({ ulid: RUN });
    const sharded = await probara([
      'snap',
      'upload',
      'stories',
      '--build-name',
      'storybook',
      '--nonce',
      'pipeline-7',
      '--shard',
      '2/3',
      '--run-ulid',
      RUN,
    ]);
    const split = await probara(
      ['snap', 'upload', 'stories', '--parallel'],
      env({ GITLAB_CI: 'true', CI_PIPELINE_ID: '4521' }),
    );
    const fromEnv = await probara(
      ['snap', 'upload', 'stories'],
      env({ PROBARA_SNAP_BUILD_NAME: 'docs', PROBARA_RUN_ULID: RUN }),
    );

    expect([sharded.exitCode, split.exitCode, fromEnv.exitCode]).toEqual([0, 0, 0]);
    expect(created()).toMatchObject([
      { name: 'storybook', ciNonce: 'pipeline-7', shard: { index: 1, total: 3 }, runUlid: RUN },
      { ciNonce: '4521' },
      { name: 'docs', runUlid: RUN },
    ]);
    expect(created()[1]).not.toHaveProperty('shard');
  });

  it('joins the build of --nonce without a shard, and leaves it open until the finalize', async () => {
    const first = await probara(['snap', 'upload', 'stories/checkout', '--nonce', 'nightly-7']);
    const second = await probara(
      ['snap', 'upload', 'stories/button'],
      env({ PROBARA_SNAP_NONCE: 'nightly-7' }),
    );
    const open = fake.snapBuilds().map(({ jobStatus, shardTotal }) => ({ jobStatus, shardTotal }));
    const finalized = await probara(['snap', 'finalize', '--nonce', 'nightly-7']);

    expect([first.exitCode, second.exitCode, finalized.exitCode]).toEqual([0, 0, 0]);
    expect(first.stderr).toContain('which waits for "probara snap finalize"');
    expect(open).toEqual([{ jobStatus: 'pending', shardTotal: null }]);
    expect(fake.snapBuilds()[0]).toMatchObject({ jobStatus: 'progress' });
    expect(fake.snapBuilds()[0]?.screenshots.map(({ name }) => name)).toEqual(['cart', 'primary']);
  });

  it('sends the commit, the branches and the pull request of the flags over their variables', async () => {
    const variables = env({
      PROBARA_SNAP_BASE_BRANCH: 'develop',
      PROBARA_SNAP_PULL_REQUEST: '40',
    });
    const other = 'b'.repeat(40);
    const flags = ['--commit', other, '--branch', 'fix/cart', '--base-branch', 'release'];
    const upload = ['snap', 'upload', 'stories/checkout'];

    const byVariable = await probara(upload, variables);
    const byFlag = await probara([...upload, ...flags, '--pull-request', '50'], variables);
    const none = await probara([...upload, '--pull-request', 'false'], variables);
    const wrong = await probara([...upload, '--pull-request', '#50']);

    expect([byVariable, byFlag, none, wrong].map((run) => run.exitCode)).toEqual([0, 0, 0, 2]);
    expect(created()).toMatchObject([
      { commit: COMMIT, branch: 'feat/cart', baseBranch: 'develop', pullRequestNumber: 40 },
      { commit: other, branch: 'fix/cart', baseBranch: 'release', pullRequestNumber: 50 },
      { commit: COMMIT, baseBranch: 'develop' },
    ]);
    expect(created()[2]).not.toHaveProperty('pullRequestNumber');
    expect(wrong.stderr).toContain(
      '[probara] --pull-request must be the number of a pull request, or false for none',
    );
  });

  it('takes the commit and the branch of the git checkout without a CI', async () => {
    const checkout = join(workspace, 'checkout');
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
    writeFiles('checkout', { 'shots/home.png': png(1) });
    git('init', '--quiet', '--initial-branch=trunk');
    const identity = ['-c', 'user.name=Probara', '-c', 'user.email=snap@probara.test'];
    git(...identity, 'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'first');

    const result = await runCli(['snap', 'upload', 'shots'], {
      env: configuredEnv(fake.baseUrl),
      cwd: checkout,
    });

    expect(result.exitCode).toBe(0);
    expect(created()).toMatchObject([{ commit: git('rev-parse', 'HEAD'), branch: 'trunk' }]);
  });

  it('prints the summary as JSON with --json', async () => {
    const result = await probara(['snap', 'upload', 'stories/checkout', '--json']);

    expect(JSON.parse(result.stdout)).toEqual({
      status: 'uploaded',
      build: {
        ulid: fake.snapBuilds()[0]?.ulid,
        number: 1,
        url: `${fake.baseUrl}/projects/PRB/snap/${fake.snapBuilds()[0]?.ulid ?? ''}`,
        jobStatus: 'progress',
      },
      screenshots: 1,
      files: 1,
    });
  });

  it('exits 1 with what Probara says when it refuses the build', async () => {
    fake.fail('snapCreateBuild', {
      status: 409,
      body: {
        error: { code: 'snap_screenshot_limit_reached', message: 'monthly screenshots used up' },
      },
    });

    const result = await probara(['snap', 'upload', 'stories']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('[probara] Could not send the Snap screenshots: ');
    expect(result.stderr).toContain('monthly screenshots used up');
  });

  it('is a usage error (2) without a directory, with a missing or empty one or a wrong flag value: nothing is sent', async () => {
    const runs = {
      none: await probara(['snap', 'upload']),
      missing: await probara(['snap', 'upload', 'nowhere']),
      empty: await probara(['snap', 'upload', 'empty']),
      file: await probara(['snap', 'upload', 'stories/home.png']),
      second: await probara(['snap', 'upload', 'stories', 'empty']),
      viewport: await probara(['snap', 'upload', 'stories', '--viewport', '1280']),
      shard: await probara(['snap', 'upload', 'stories', '--shard', '3/2']),
      colorMode: await probara(['snap', 'upload', 'stories', '--color-mode', 'dim']),
      disabled: await probara(['snap', 'upload', 'empty'], env({ PROBARA_ENABLED: 'false' })),
    };

    expect(Object.values(runs).map((run) => run.exitCode)).toEqual(Array(9).fill(2));
    expect(runs.none.stderr).toContain(
      '[probara] The directory of the screenshots is missing. Run "probara snap upload --help" for usage.',
    );
    expect(runs.missing.stderr).toContain('[probara] nowhere is not a directory');
    expect(runs.empty.stderr).toContain('[probara] empty holds no image and no .aria.yml file');
    expect(runs.file.stderr).toContain('[probara] stories/home.png is not a directory');
    expect(runs.second.stderr).toContain('[probara] empty holds no image and no .aria.yml file');
    expect(runs.viewport.stderr).toContain(
      '[probara] --viewport takes <width>x<height> in pixels, such as 1280x720',
    );
    expect(runs.shard.stderr).toContain(
      '[probara] --shard takes <index>/<total>, from 1, such as 2/3',
    );
    expect(runs.colorMode.stderr).toContain('[probara] --color-mode must be one of light, dark');
    expect(fake.requests).toEqual([]);
  });

  it('looks the branch of a dispatched commit up by its pull request, and never takes the default one', async () => {
    let pulls: unknown[] = [];
    const github = createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(pulls));
    }).listen(0, '127.0.0.1');
    await once(github, 'listening');
    const event = join(workspace, 'dispatch.json');
    writeFileSync(
      event,
      JSON.stringify({
        repository: { default_branch: 'main' },
        client_payload: { git: { sha: COMMIT } },
      }),
    );
    const dispatched = env({
      PROBARA_COMMIT: undefined,
      PROBARA_BRANCH: undefined,
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'repository_dispatch',
      GITHUB_EVENT_PATH: event,
      GITHUB_REPOSITORY: 'acme/shop',
      GITHUB_REF_NAME: 'main',
      GITHUB_TOKEN: 'github-token',
      GITHUB_SHA: 'b'.repeat(40),
      GITHUB_API_URL: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
    });
    try {
      const unknown = await probara(['snap', 'upload', 'stories'], dispatched);
      expect(unknown.exitCode).toBe(2);
      expect(unknown.stderr).toContain('The branch is not known: set PROBARA_BRANCH');
      expect(fake.requests).toEqual([]);
      const head = { sha: COMMIT, ref: 'feat/cart', repo: { full_name: 'acme/shop' } };
      pulls = [{ number: 8, state: 'open', head, base: { ref: 'main' } }];
      const known = await probara(['snap', 'upload', 'stories'], dispatched);
      expect(known.exitCode, known.stderr).toBe(0);
      expect(created()).toMatchObject([
        { commit: COMMIT, branch: 'feat/cart', pullRequestNumber: 8 },
      ]);
    } finally {
      github.close();
    }
  });

  it('takes a build name with spaces and letters of any language, and finalizes it by that name', async () => {
    const name = 'Diseño system (dark)';
    const sent = await probara([
      ...['snap', 'upload', 'stories', '--build-name', name],
      ...['--parallel', '--nonce', 'pipeline-9'],
    ]);
    expect(sent.exitCode, sent.stderr).toBe(0);
    const finalized = await probara([
      ...['snap', 'finalize', '--nonce', 'pipeline-9', '--build-name', name.normalize('NFD')],
    ]);
    expect(finalized.exitCode, finalized.stderr).toBe(0);
    expect(fake.snapBuilds().map((build) => build.name)).toEqual([name]);
    fake.concludeSnapBuild(fake.snapBuilds()[0]?.ulid ?? '', {
      jobStatus: 'complete',
      conclusion: 'no-changes',
    });
    const waited = await probara(['snap', 'wait', '--build-name', name]);
    expect(waited.exitCode, waited.stderr).toBe(0);

    const refused = await probara(['snap', 'upload', 'stories', '--build-name', 'dark\u200b']);
    expect(refused.exitCode).toBe(1);
  });

  it('asks Probara for the branch of a tag, where the job signs in with its identity', async () => {
    await fake.close();
    fake = await startFakeProbara({ token: TOKEN, snapCi: { project: 'PRB', oidc: true } });
    const tagged = env({
      PROBARA_API_TOKEN: undefined,
      PROBARA_BRANCH: undefined,
      ...githubOidcEnv(fake.githubOidcUrl),
      GITHUB_REF: 'refs/tags/v1',
      GITHUB_REF_NAME: 'v1',
      GITHUB_REF_TYPE: 'tag',
    });

    const sent = await probara(['snap', 'upload', 'stories'], tagged);
    expect(sent.exitCode, sent.stderr).toBe(0);
    expect(created()).toMatchObject([{ commit: COMMIT, branch: 'feat/cart' }]);
    const skipped = await probara(['snap', 'skip'], tagged);
    expect(skipped.exitCode, skipped.stderr).toBe(0);
    const dry = await probara(['snap', 'upload', 'stories', '--dry-run'], tagged);
    expect(dry.exitCode).toBe(2);
    expect(dry.stderr).toContain('The branch is not known: set PROBARA_BRANCH');
  });

  it('is a usage error (2) without a full commit or a branch: nothing is sent', async () => {
    const noCommit = await probara(
      ['snap', 'upload', 'stories'],
      env({ PROBARA_COMMIT: undefined }),
    );
    const shortCommit = await probara(
      ['snap', 'upload', 'stories'],
      env({ PROBARA_COMMIT: 'abc123' }),
    );
    const noBranch = await probara(
      ['snap', 'upload', 'stories'],
      env({ PROBARA_BRANCH: undefined }),
    );

    expect([noCommit.exitCode, shortCommit.exitCode, noBranch.exitCode]).toEqual([2, 2, 2]);
    expect(noCommit.stderr).toContain(
      '[probara] The commit is not known: set PROBARA_COMMIT to the full SHA of the commit the screenshots are of',
    );
    expect(shortCommit.stderr).toContain(
      '[probara] The commit is not known: set PROBARA_COMMIT to the full SHA',
    );
    expect(noBranch.stderr).toContain(
      '[probara] The branch is not known: set PROBARA_BRANCH to the branch the screenshots are of',
    );
    expect(fake.requests).toEqual([]);
  });

  it('sends every image format, and an ARIA snapshot with the image of its name', async () => {
    writeFiles('formats', {
      'cart.jpg': new Uint8Array([0xff, 0xd8, 0xff, 1]),
      'cart.aria.yml': '- button "Pay"',
      'hero.gif': 'GIF89a...',
      'menu.aria.yaml': '- list',
      'photo.webp': 'RIFF....WEBP',
      'phone.avif': '....ftypavif',
      'price.txt': '12 EUR',
    });

    const result = await probara(['snap', 'upload', 'formats']);

    expect(result.exitCode).toBe(0);
    const sent = fake.snapBuilds()[0]?.screenshots ?? [];
    expect(sent.map(({ name, kind, parentName }) => [name, kind, parentName])).toEqual([
      ['cart', 'aria', 'cart'],
      ['cart', undefined, undefined],
      ['hero', undefined, undefined],
      ['menu', 'aria', undefined],
      ['phone', undefined, undefined],
      ['photo', undefined, undefined],
    ]);
  });

  it('gives an ARIA snapshot what the .probara.json of its image says', async () => {
    writeFiles('paired', {
      'cart.aria.yml': '- button "Pay"',
      'cart.png': png(1),
      'cart.png.probara.json': JSON.stringify({
        name: 'Cart',
        browser: 'webkit',
        diff: 'strict',
        test: { titlePath: ['Cart'], file: 'cart.spec.ts' },
      }),
    });

    const result = await probara(['snap', 'upload', 'paired', '--browser', 'chromium']);

    expect(result.exitCode).toBe(0);
    const test = { titlePath: ['Cart'], file: 'cart.spec.ts' };
    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([
      { name: 'Cart', kind: 'aria', parentName: 'Cart', browser: 'webkit', test },
      { name: 'Cart', browser: 'webkit', diff: 'strict', test },
    ]);
    expect(fake.snapBuilds()[0]?.screenshots[0]).not.toHaveProperty('diff');
  });

  it('sends the texts --files names, each with its extension in its name and its own type', async () => {
    writeFiles('texts', { 'api/cart.json': '{"total":12}', 'mail.txt': 'Hi', 'mail.html': '<p>' });

    const result = await probara(['snap', 'upload', 'texts', '--files', '**/*']);

    expect(result.exitCode).toBe(0);
    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([
      { name: 'api/cart.json', kind: 'text' },
      { name: 'mail.html', kind: 'text' },
      { name: 'mail.txt', kind: 'text' },
    ]);
    const types = fake
      .requestsTo('snapUploadFile')
      .map(({ body }) => (body as { type: string }).type);
    expect(types.map((type) => type.split(';')[0]).sort()).toEqual([
      'application/json',
      'text/html',
      'text/plain',
    ]);
  });

  it('says to use diff for a .probara.json with threshold: nothing is sent', async () => {
    writeFiles('old', { 'home.png': png(1), 'home.png.probara.json': '{"threshold":0.2}' });

    const result = await probara(['snap', 'upload', 'old']);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(
      'old/home.png.probara.json: threshold is no field any more: use diff, such as "tolerant" or { "detectors": [...] }',
    );
    expect(fake.requests).toEqual([]);
  });

  it('signs in with the identity of the GitHub Actions job without a token', async () => {
    await fake.close();
    fake = await startFakeProbara({ token: TOKEN, snapCi: { project: 'PRB', oidc: true } });
    const github = { PROBARA_API_TOKEN: undefined, ...githubOidcEnv(fake.githubOidcUrl) };

    const result = await probara(
      ['snap', 'upload', 'stories', '--debug'],
      env({ ...github, PROBARA_PROJECT: undefined }),
    );

    expect(result.exitCode).toBe(0);
    expect(fake.snapBuilds()[0]?.screenshots).toHaveLength(3);
    expect(fake.snapBuilds()[0]?.projectId).toBe('PRB');
    expect(result.stderr).toContain('with the identity GitHub Actions gives the job (OIDC)');
    expect(result.stderr).not.toContain('fake-snap-');
    expect(result.stderr).not.toContain('fake-id-token');
  });

  it('sends the pull requests of a merge queue with the identity of its job, and of no other job', async () => {
    const branch = `gh-readonly-queue/main/pr-41-${COMMIT}`;
    const upload = async (job: FakeSnapJob, variables: Record<string, string>) => {
      await fake.close();
      fake = await startFakeProbara({
        token: TOKEN,
        snapCi: { project: 'PRB', oidc: true, job },
      });
      return probara(
        ['snap', 'upload', 'stories'],
        env({
          PROBARA_API_TOKEN: undefined,
          ...githubOidcEnv(fake.githubOidcUrl),
          PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS: '41,42',
          ...variables,
        }),
      );
    };

    const queued = await upload(
      { event: 'merge_group', branch, pullRequestNumber: 41 },
      {
        GITHUB_EVENT_NAME: 'merge_group',
        PROBARA_BRANCH: branch,
        PROBARA_SNAP_PULL_REQUEST: '41',
      },
    );
    expect(queued.exitCode, queued.stderr).toBe(0);
    expect(created()[0]).toMatchObject({ branch, mergeQueuePullRequestNumbers: [41, 42] });

    const pushed = await upload({}, {});
    expect(pushed.exitCode).not.toBe(0);
    expect(pushed.stderr).toContain(
      'set PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS only in a merge_group run',
    );
  });

  it('lets the job skip and wait for a build the same way, and not download it', async () => {
    await fake.close();
    fake = await startFakeProbara({ token: TOKEN, snapCi: { project: 'PRB', oidc: true } });
    const job = env({
      PROBARA_API_TOKEN: undefined,
      PROBARA_PROJECT: undefined,
      ...githubOidcEnv(fake.githubOidcUrl),
    });

    const skip = await probara(['snap', 'skip'], job);
    const wait = await probara(['snap', 'wait'], job);
    const download = await probara(['snap', 'download', '--output', 'out'], job);

    expect(skip.exitCode, skip.stderr).toBe(0);
    expect(wait.exitCode, wait.stderr).toBe(0);
    expect(download.exitCode).toBe(2);
    expect(download.stderr).not.toContain('id-token');
  });

  it('names the permission a GitHub Actions job without a token lacks', async () => {
    const github = {
      PROBARA_API_TOKEN: undefined,
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'push',
    };

    const upload = await probara(['snap', 'upload', 'stories'], env(github));
    const importing = await probara(['run', 'create'], env(github));

    expect([upload.exitCode, importing.exitCode]).toEqual([2, 2]);
    expect(upload.stderr).toContain('or give the job the permission id-token: write');
    expect(importing.stderr).not.toContain('id-token');
    expect(fake.requests).toEqual([]);
  });

  it('exits 1 for an image file that is not an image: nothing is sent', async () => {
    writeFiles('broken', { 'home.png': 'not a PNG' });

    const result = await probara(['snap', 'upload', 'broken']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      '[probara] Could not send the Snap screenshots: the screenshot "home" is not an image Probara takes: PNG, JPEG, WebP, AVIF or GIF',
    );
    expect(fake.requests).toEqual([]);
  });

  it('reads the directory but sends nothing and exits 0 while reporting is off', async () => {
    const result = await probara(
      ['snap', 'upload', 'stories', '--json'],
      env({ PROBARA_ENABLED: 'false' }),
    );

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ status: 'disabled' });
    expect(result.stderr).toContain('no screenshot was sent');
    expect(fake.requests).toEqual([]);
  });

  it('takes the files of --files and leaves out the ones of --ignore, each repeatable', async () => {
    const some = await probara([
      'snap',
      'upload',
      'stories',
      '--files',
      'checkout/*.png',
      '--files',
      '*.png',
    ]);
    const rest = await probara(['snap', 'upload', 'stories', '--ignore', '{checkout,button}/**']);
    const other = await probara(['snap', 'upload', 'stories', '--files', '**/*.bin']);
    const none = await probara(['snap', 'upload', 'stories', '--files', 'nothing/*.png']);

    expect([some, rest, other, none].map((run) => run.exitCode)).toEqual([0, 0, 2, 2]);
    expect(
      fake.snapBuilds().map((build) => build.screenshots.map((screenshot) => screenshot['name'])),
    ).toEqual([['checkout/cart', 'home'], ['home']]);
    expect(other.stderr).toContain(
      '[probara] stories holds files Probara Snap does not take: archive.bin',
    );
    expect(none.stderr).toContain('[probara] No file under stories matches nothing/*.png');
  });

  it('reads what a screenshot is from the .probara.json next to it, over the flags', async () => {
    writeFiles('described', {
      'cart.png': png(1),
      'cart.png.probara.json': JSON.stringify({
        $schema: 'https://example.com/schema.json',
        name: 'Cart',
        browser: 'webkit',
        viewport: { width: 390, height: 844 },
        colorMode: 'dark',
        url: 'https://shop.example/cart',
        baseName: ['Basket', 'Old cart'],
        diff: 'sensitive',
        locale: 'es',
        repeat: 1,
        test: { titlePath: ['Cart', 'shows the cart'], file: 'cart.spec.ts' },
        colour: 'red',
      }),
      'home.png': png(2),
    });

    const result = await probara([
      'snap',
      'upload',
      'described',
      '--files',
      '**/*',
      '--browser',
      'chromium',
      '--base-name',
      'old/{name}',
    ]);

    expect(result.exitCode).toBe(0);
    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([
      {
        name: 'Cart',
        browser: 'webkit',
        viewport: { width: 390, height: 844 },
        colorMode: 'dark',
        url: 'https://shop.example/cart',
        baseName: ['Basket', 'Old cart'],
        diff: 'sensitive',
        locale: 'es',
        repeat: 1,
        test: { titlePath: ['Cart', 'shows the cart'], file: 'cart.spec.ts' },
      },
      { name: 'home', browser: 'chromium', baseName: 'old/home' },
    ]);
    expect(result.stderr).toContain(
      '[probara] described/cart.png.probara.json: ignored the unknown field colour',
    );
  });

  it('is a usage error (2) for a .probara.json that cannot be used: every problem is named, nothing is sent', async () => {
    writeFiles('misdescribed', {
      'a.png': png(1),
      'a.png.probara.json': '{ name: ',
      'b.png': png(2),
      'b.png.probara.json':
        '{"viewport":{"width":"wide"},"colorMode":"dim","name":"","test":{"title":"x"}}',
      'c.png': png(3),
      'c.png.probara.json': '[]',
    });
    const result = await probara(['snap', 'upload', 'misdescribed']);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('misdescribed/a.png.probara.json is not valid JSON');
    expect(result.stderr).toContain('misdescribed/b.png.probara.json: name must be a text');
    expect(result.stderr).toContain(
      'misdescribed/b.png.probara.json: viewport must be { "width": 1280, "height": 720 }, in pixels',
    );
    expect(result.stderr).toContain(
      'misdescribed/b.png.probara.json: colorMode must be light or dark',
    );
    expect(result.stderr).toContain(
      'misdescribed/b.png.probara.json: test must be an object with only automationKey, project, caseDisplayIds',
    );
    expect(result.stderr).toContain('misdescribed/c.png.probara.json must hold a JSON object');
    expect(fake.requests).toEqual([]);
  });

  it('sends the mode, the subset and the reference of the flags, over their variables', async () => {
    const reference = 'C'.repeat(40);
    const byFlag = await probara(
      [
        ...['snap', 'upload', 'stories', '--mode', 'monitoring', '--subset'],
        ...['--reference-branch', 'release', '--reference-commit', reference],
      ],
      env({ PROBARA_SNAP_MODE: 'ci', PROBARA_SNAP_REFERENCE_BRANCH: 'develop' }),
    );
    const byVariable = await probara(
      ['snap', 'upload', 'stories'],
      env({ PROBARA_SNAP_SUBSET: 'true', PROBARA_SNAP_REFERENCE_BRANCH: 'develop' }),
    );
    const wrong = await probara(['snap', 'upload', 'stories', '--reference-commit', 'abc']);

    expect([byFlag, byVariable, wrong].map((run) => run.exitCode)).toEqual([0, 0, 2]);
    expect(created()).toMatchObject([
      {
        mode: 'monitoring',
        subset: true,
        referenceBranch: 'release',
        referenceCommit: reference.toLowerCase(),
      },
      { subset: true, referenceBranch: 'develop' },
    ]);
    expect(wrong.stderr).toContain('[probara] --reference-commit must be a full commit SHA');
  });

  it('gives --base-name to one screenshot, and asks for {name} with several', async () => {
    const one = await probara(['snap', 'upload', 'stories/checkout', '--base-name', 'basket']);
    const several = await probara(['snap', 'upload', 'stories', '--base-name', 'basket']);

    expect([one.exitCode, several.exitCode]).toEqual([0, 2]);
    expect(fake.snapBuilds()[0]?.screenshots).toMatchObject([{ name: 'cart', baseName: 'basket' }]);
    expect(several.stderr).toContain(
      '[probara] --base-name names 3 screenshots the same: write {name} where the name of each one goes, such as old/{name}',
    );
  });

  it('prints what it would send with --dry-run, without a token: nothing is sent', async () => {
    const unset = { PROBARA_API_TOKEN: undefined, PROBARA_PROJECT: undefined };
    const listed = await probara(['snap', 'upload', 'stories', '--dry-run'], env(unset));
    const json = await probara(
      ['snap', 'upload', 'stories/checkout', '--dry-run', '--json'],
      env({ ...unset, PROBARA_ENABLED: 'false' }),
    );

    expect([listed.exitCode, json.exitCode]).toEqual([0, 0]);
    expect(listed.stdout).toBe('button/primary\ncheckout/cart\nhome\n');
    expect(listed.stderr).toContain('Dry run: 3 screenshots would go to the Snap build "default"');
    expect(JSON.parse(json.stdout)).toMatchObject({
      status: 'dry-run',
      dryRun: { build: { commit: COMMIT }, screenshots: [{ name: 'cart' }] },
    });
    expect(fake.requests).toEqual([]);
  });

  it('exits 0 when Probara refuses the build and --ignore-upload-failures or its variable is set, not on a usage error', async () => {
    fake.fail('snapCreateBuild', { status: 403, body: { error: { code: 'forbidden' } } });
    const upload = ['snap', 'upload', 'stories'];
    const byFlag = await probara([...upload, '--ignore-upload-failures']);
    const byVariable = await probara(upload, env({ PROBARA_SNAP_IGNORE_UPLOAD_FAILURES: 'true' }));
    const usage = await probara(['snap', 'upload', 'nowhere', '--ignore-upload-failures']);

    expect([byFlag, byVariable, usage].map((run) => run.exitCode)).toEqual([0, 0, 2]);
    expect(byFlag.stderr).toContain('[probara] Could not send the Snap screenshots: ');
    expect(byFlag.stderr).toContain('The failure is ignored (--ignore-upload-failures): exit 0');
    expect(byVariable.stderr).toContain(
      'The failure is ignored (PROBARA_SNAP_IGNORE_UPLOAD_FAILURES): exit 0',
    );
  });

  it('documents its options from the registry', async () => {
    const result = await runCli(['snap', 'upload', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: probara snap upload [options] <dir>...');
    expect(optionsOf('snap upload').map((option) => option.name)).toEqual([
      'project',
      'base-url',
      'build-name',
      'nonce',
      'base-branch',
      'pull-request',
      'mode',
      'subset',
      'reference-branch',
      'reference-commit',
      'diff',
      'allow-empty',
      'files',
      'ignore',
      'base-name',
      'ignore-upload-failures',
      'shard',
      'parallel',
      'browser',
      'viewport',
      'color-mode',
      'run-ulid',
      'branch',
      'commit',
      'dry-run',
      'timeout',
      'max-retries',
      'json',
      'debug',
      'help',
    ]);
    expect(result.stdout).toMatch(/^ {2}--timeout <ms> +/m);
  });
});
