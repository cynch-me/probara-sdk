import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uploadSnapScreenshots } from '@probara/core';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configuredEnv, runCli, TOKEN, type CliRun } from './support/run-cli.js';

const COMMIT = 'a'.repeat(40);

let fake: FakeProbara;
let workspace: string;

beforeEach(async () => {
  fake = await startFakeProbara({ token: TOKEN });
  workspace = mkdtempSync(join(tmpdir(), 'probara-cli-snap-download-'));
});

afterEach(async () => {
  await fake.close();
  rmSync(workspace, { recursive: true, force: true });
});

function png(seed: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]);
}

function env(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return configuredEnv(fake.baseUrl, { PROBARA_COMMIT: COMMIT, ...extra });
}

async function probara(args: readonly string[], variables = env()): Promise<CliRun> {
  const run = await runCli(args, { env: variables, cwd: workspace });
  expect(run.stdout + run.stderr).not.toContain(TOKEN);
  return run;
}

/** Sends the screenshots as a compared build of `COMMIT`: the first changed, the others did not. */
async function sendBuild(
  names: readonly string[],
  {
    branch = 'feat/cart',
    type,
    jobStatus = 'complete',
    ...build
  }: {
    branch?: string;
    type?: 'reference';
    jobStatus?: 'complete' | 'progress';
    buildName?: string;
    mode?: 'monitoring';
  } = {},
): Promise<string> {
  const silent = () => undefined;
  const summary = await uploadSnapScreenshots({
    env: env({ PROBARA_BRANCH: branch }),
    ...build,
    logger: { debug: silent, info: silent, warn: silent, error: silent },
    screenshots: names.map((name, index) => ({ name, body: png(index) })),
    cwd: workspace,
  });
  const ulid = summary.build?.ulid ?? '';
  fake.concludeSnapBuild(ulid, {
    jobStatus,
    ...(jobStatus === 'complete' ? { conclusion: 'changes-detected' } : {}),
    ...(type === undefined ? {} : { type }),
  });
  fake.compareSnapBuild(ulid, [
    ...names.map((name, index) =>
      index === 0
        ? { name, status: 'changed' as const, base: png(100), mask: png(200) }
        : { name, status: 'unchanged' as const, base: png(index) },
    ),
    { name: 'gone', status: 'removed', base: png(101) },
  ]);
  return ulid;
}

function filesUnder(dir: string): string[] {
  return readdirSync(join(workspace, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(join(workspace, dir).length + 1))
    .sort();
}

describe('probara snap download', () => {
  it('writes the screenshots of the build of the commit under a directory named by its number', async () => {
    await sendBuild(['checkout/cart', 'home']);
    const result = await probara(['snap', 'download']);

    expect(result.exitCode).toBe(0);
    expect(filesUnder('probara-snap-1')).toEqual(['checkout/cart.png', 'home.png']);
    expect(readFileSync(join(workspace, 'probara-snap-1/home.png'))).toEqual(Buffer.from(png(1)));
    expect(result.stderr).toContain(
      '[probara] Downloaded 2 files of the Snap build #1 to probara-snap-1',
    );
  });

  it('writes the baseline, the screenshot and the marked changes of what differs with --diffs', async () => {
    const base = await sendBuild(['checkout/cart', 'home'], { type: 'reference', branch: 'main' });
    const ulid = await sendBuild(['checkout/cart', 'home']);
    fake.concludeSnapBuild(ulid, { jobStatus: 'complete', base });
    const result = await probara([
      ...['snap', 'download', '--build', ulid, '--diffs', '--output', 'out/diffs', '--json'],
    ]);

    expect(result.exitCode).toBe(0);
    expect(filesUnder('out/diffs')).toEqual([
      'checkout/cart.base.png',
      'checkout/cart.diff.png',
      'checkout/cart.png',
      'gone.base.png',
    ]);
    expect(readFileSync(join(workspace, 'out/diffs/checkout/cart.diff.png'))).toEqual(
      Buffer.from(png(200)),
    );
    expect(JSON.parse(result.stdout)).toEqual({
      status: 'downloaded',
      build: {
        ulid,
        number: 2,
        url: expect.stringContaining(ulid) as string,
        base: { ulid: base, number: 1, commit: COMMIT, branch: 'main' },
      },
      directory: join(workspace, 'out/diffs'),
      files: [
        'checkout/cart.base.png',
        'checkout/cart.png',
        'checkout/cart.diff.png',
        'gone.base.png',
      ],
    });
    expect(result.stderr).toContain(
      '[probara] Downloaded 4 files of the Snap build #2, compared with #1 of main, to out/diffs',
    );
  });

  it('gives each file the extension of its content, an ARIA snapshot and a text too', async () => {
    const silent = () => undefined;
    const encode = (text: string) => new TextEncoder().encode(text);
    const summary = await uploadSnapScreenshots({
      env: env({ PROBARA_BRANCH: 'feat/cart' }),
      logger: { debug: silent, info: silent, warn: silent, error: silent },
      screenshots: [
        { name: 'cart', body: new Uint8Array([0xff, 0xd8, 0xff, 1]) },
        { name: 'cart', kind: 'aria', body: encode('- button "Pay"') },
        { name: 'api/cart.json', kind: 'text', extension: 'json', body: encode('{}') },
        { name: 'price', kind: 'text', body: encode('12 EUR') },
      ],
      cwd: workspace,
    });
    fake.concludeSnapBuild(summary.build?.ulid ?? '', {
      jobStatus: 'complete',
      conclusion: 'no-changes',
    });

    const result = await probara(['snap', 'download', '--output', 'out']);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(filesUnder('out')).toEqual(['api/cart.json', 'cart.aria.yml', 'cart.jpg', 'price.txt']);
    expect(readFileSync(join(workspace, 'out/cart.aria.yml'), 'utf8')).toBe('- button "Pay"');
  });

  it('keeps every file inside the directory, and each name its own file', async () => {
    await sendBuild(['../../escape', 'Cart', 'cart', 'a:b?']);
    const result = await probara(['snap', 'download', '--output', 'out']);

    expect(result.exitCode).toBe(0);
    expect(filesUnder('out')).toEqual(['Cart.png', 'a-b-.png', 'cart (2).png', 'escape.png']);
    expect(readdirSync(workspace)).toEqual(['out']);
  });

  it('reads every page of a large build', async () => {
    const names = Array.from({ length: 130 }, (_, index) => `page-${index}`);
    await sendBuild(names);
    const result = await probara(['snap', 'download', '--output', 'out']);

    expect(result.exitCode).toBe(0);
    expect(filesUnder('out')).toHaveLength(130);
  });

  it('downloads the build the next one is compared with, of the base branch, with --reference', async () => {
    const reference = await sendBuild(['home'], { type: 'reference', branch: 'main' });
    await sendBuild(['other'], { type: 'reference', branch: 'release/1' });
    await sendBuild(['cart']);
    const result = await probara(['snap', 'download', '--reference', '--output', 'out', '--json']);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(filesUnder('out')).toEqual(['home.png']);
    expect(JSON.parse(result.stdout)).toMatchObject({ build: { ulid: reference } });
    expect(fake.requestsTo('snapReferenceBuild').map(({ search }) => search)).toEqual([
      '?name=default&mode=ci',
    ]);
    expect(fake.requestsTo('snapListBuilds')).toEqual([]);
  });

  it('picks the reference build by --branch, --build-name and --mode', async () => {
    const main = await sendBuild(['main'], { type: 'reference', branch: 'main' });
    const release = await sendBuild(['release'], { type: 'reference', branch: 'release/2' });
    const live = await sendBuild(['live'], {
      ...{ type: 'reference', branch: 'nightly' },
      ...{ buildName: 'live', mode: 'monitoring' },
    });
    await sendBuild(['later'], { type: 'reference', branch: 'main', jobStatus: 'progress' });
    const pick = async (...args: string[]) => {
      const run = await probara([
        ...['snap', 'download', '--reference', '--json', '--output', `out-${args.join('')}`],
        ...args,
      ]);
      expect(run.exitCode, run.stderr).toBe(0);
      return (JSON.parse(run.stdout) as { build: { ulid: string } }).build.ulid;
    };

    expect(await pick()).toBe(main);
    expect(await pick('--branch', 'main')).toBe(main);
    expect(await pick('--branch', 'release/2')).toBe(release);
    expect(await pick('--branch', 'release/*')).toBe(release);
    expect(await pick('--build-name', 'live', '--mode', 'monitoring')).toBe(live);
    expect(fake.requestsTo('snapReferenceBuild').map(({ search }) => search)).toEqual([
      '?name=default&mode=ci',
      '?name=default&mode=ci&branch=main',
      '?name=default&mode=ci&branch=release%2F2',
      '?name=default&mode=ci&branch=release%2F*',
      '?name=live&mode=monitoring',
    ]);
    expect(fake.requestsTo('snapListBuilds')).toEqual([]);
  });

  it('exits 1 when nothing can be the baseline, and says what was asked and what to do', async () => {
    await sendBuild(['cart']);
    const asked = async (...args: string[]) => {
      const run = await probara(['snap', 'download', '--reference', ...args]);
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain(
        'Wait until a build there is compared and approved, or check --build-name, --branch and --mode',
      );
      return run.stderr;
    };

    expect(await asked()).toContain(
      'no Snap build named "default" can be the baseline of the base branch of the project (mode ci)',
    );
    expect(await asked('--branch', 'release/*', '--build-name', 'web')).toContain(
      'no Snap build named "web" can be the baseline of the branch release/* (mode ci)',
    );
    expect(await asked('--mode', 'monitoring')).toContain(
      'no Snap build named "default" can be the baseline of any branch (mode monitoring)',
    );
  });

  it('exits 1 for a branch pattern Probara refuses, with its reason', async () => {
    const result = await probara(['snap', 'download', '--reference', '--branch', 'release/[12]']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('A pattern takes no [ ] ranges');
  });

  it('exits 2 for --reference with what names another build', async () => {
    const both = await probara(['snap', 'download', '--reference', '--nonce', 'n']);
    const alone = await probara(['snap', 'download', '--mode', 'monitoring']);

    expect([both, alone].map((run) => run.exitCode)).toEqual([2, 2]);
    expect(both.stderr).toContain('--reference takes no --build, --nonce or --commit');
    expect(alone.stderr).toContain('--branch and --mode pick a reference build: pass --reference');
  });

  it('is a usage error (2) for a directory that holds files: nothing is written', async () => {
    await sendBuild(['home']);
    mkdirSync(join(workspace, 'out/kept'), { recursive: true });
    const result = await probara(['snap', 'download', '--output', 'out']);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('[probara] out is not empty: pass --output an empty directory');
    expect(filesUnder('out')).toEqual([]);
  });

  it('exits 1 and says which token it needs when its own is refused', async () => {
    await sendBuild(['home']);
    fake.fail('snapListDiffs', { status: 403, body: { error: { code: 'forbidden' } } });
    const result = await probara(['snap', 'download']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      'The token in PROBARA_API_TOKEN cannot read the images of this project: snap download takes an app token with the test-reporting scope, an upload key of the project, or the personal API token of a person with access to it',
    );
    expect(existsSync(join(workspace, 'probara-snap-1'))).toBe(false);
  });

  it('exits 1 for a build still being compared, or that no lookup finds', async () => {
    const missing = await probara(['snap', 'download']);
    const ulid = await sendBuild(['home']);
    fake.concludeSnapBuild(ulid, { jobStatus: 'progress' });
    const pending = await probara(['snap', 'download', '--build', ulid]);
    const wrong = await probara(['snap', 'download', '--build', 'nope']);

    expect([missing, pending, wrong].map((run) => run.exitCode)).toEqual([1, 1, 2]);
    expect(missing.stderr).toContain(`no Snap build named "default" has the commit ${COMMIT}`);
    expect(pending.stderr).toContain(
      'The Snap build #1 is still progress: run probara snap wait first',
    );
  });
});
