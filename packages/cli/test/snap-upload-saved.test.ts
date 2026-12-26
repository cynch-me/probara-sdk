import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { uploadSnapScreenshots, type UploadSnapOptions } from '@probara/core';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configuredEnv, runCli, TOKEN, type CliRun } from './support/run-cli.js';

const COMMIT = 'a'.repeat(40);
const KEY = 'cart.spec.ts > shows the cart';

let fake: FakeProbara;
let workspace: string;

beforeEach(async () => {
  fake = await startFakeProbara({ token: TOKEN });
  workspace = mkdtempSync(join(tmpdir(), 'probara-cli-snap-saved-'));
});

afterEach(async () => {
  await fake.close();
  rmSync(workspace, { recursive: true, force: true });
});

function png(seed: number): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]);
}

const textOf = (text: string) => new TextEncoder().encode(text);

function env(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return configuredEnv(fake.baseUrl, {
    PROBARA_COMMIT: COMMIT,
    PROBARA_BRANCH: 'feat/cart',
    ...extra,
  });
}

async function probara(args: readonly string[], variables = env()): Promise<CliRun> {
  const run = await runCli(args, { env: variables, cwd: workspace });
  expect(run.stdout + run.stderr).not.toContain(TOKEN);
  return run;
}

/** What a reporter does with its run: saves it with `output`, sends it without. */
async function report(
  options: Partial<UploadSnapOptions>,
  extra: Record<string, string> = {},
): Promise<string> {
  const silent = () => undefined;
  const { status } = await uploadSnapScreenshots({
    env: env(extra),
    logger: { debug: silent, info: silent, warn: silent, error: silent },
    sdk: { name: '@probara/vitest-reporter', version: '1.2.3' },
    screenshots: [],
    cwd: workspace,
    ...options,
  });
  return status;
}

/** A run with an image, its ARIA snapshot, a text and the image of a failure with its trace. */
function wholeRun(): Partial<UploadSnapOptions> {
  writeFileSync(join(workspace, 'trace.zip'), new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]));
  const test = {
    automationKey: KEY,
    titlePath: ['shows the cart'],
    file: 'cart.spec.ts',
    line: 7,
    retry: 1,
    retries: 2,
    captureIndex: 3,
    annotations: [{ type: 'issue', description: 'SHOP-1' }],
    caseDisplayIds: ['SHOP-45'],
  };
  const taken = { browser: 'chromium', viewport: { width: 1280, height: 720 }, test };
  return {
    screenshots: [
      {
        ...taken,
        name: 'Checkout / cart',
        body: png(1),
        tags: ['cart'],
        diff: 'tolerant',
        colorMode: 'dark',
        url: 'https://shop.example/cart',
        automationLibrary: { name: 'playwright', version: '1.60.0' },
      },
      {
        ...taken,
        name: 'Checkout / cart',
        kind: 'aria',
        parentName: 'Checkout / cart',
        colorMode: 'dark',
        body: textOf('- button "Pay"'),
      },
      { ...taken, name: 'prices.json', kind: 'text', extension: 'json', body: textOf('{}') },
      {
        ...taken,
        name: 'shows the cart',
        kind: 'failure',
        body: png(2),
        trace: join(workspace, 'trace.zip'),
      },
    ],
    testReport: { status: 'failed', startedAt: 1_790_000_000_000, durationMs: 1200 },
  };
}

function shard(index: number): Record<string, unknown> {
  return fake.requestsTo('snapFinalizeShard')[index]?.body as Record<string, unknown>;
}

describe('probara snap upload of a folder a run saved', () => {
  it('sends what the reporter would have sent, with the same names, metadata, texts, trace and test report', async () => {
    const run = wholeRun();
    expect(await report(run)).toBe('uploaded');
    expect(await report({ ...run, output: '.probara-snap' })).toBe('saved');

    const result = await probara(['snap', 'upload', '.probara-snap']);

    expect(result.exitCode, result.stderr).toBe(0);
    const [direct, saved] = fake.snapBuilds();
    const sorted = (shots: readonly Record<string, unknown>[] = []) =>
      [...shots].sort((a, b) => String(a['sha256']).localeCompare(String(b['sha256'])));
    expect(sorted(saved?.screenshots)).toEqual(sorted(direct?.screenshots));
    expect(saved?.screenshots).toHaveLength(4);
    expect(shard(1)['testReport']).toEqual(shard(0)['testReport']);
    expect(result.stderr).not.toContain('unknown field');
  });

  it('sends one build for each build name the runs of several folders had, with their options', async () => {
    const one = { screenshots: [{ name: 'home', body: png(1) }] };
    const passed = { status: 'passed', startedAt: 2000, durationMs: 10 } as const;
    const failed = { status: 'failed', startedAt: 1000, durationMs: 5 } as const;
    await report({ ...one, output: 'web/snap', buildName: 'web', testReport: passed });
    await report({
      ...{ output: 'admin/snap', buildName: 'web', testReport: failed },
      screenshots: [{ name: 'users', body: png(2) }],
    });
    await report({ ...one, output: 'ui/snap', buildName: 'ui', subset: true, mode: 'monitoring' });

    const folders = ['web/snap', 'admin/snap', 'ui/snap'];
    const result = await probara(['snap', 'upload', ...folders, '--json']);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(
      fake.snapBuilds().map(({ name, options, screenshots }) => ({
        name,
        mode: options.mode,
        subset: options.subset,
        screenshots: screenshots.map((screenshot) => screenshot['name']),
      })),
    ).toEqual([
      { name: 'web', mode: 'ci', subset: false, screenshots: ['home', 'users'] },
      { name: 'ui', mode: 'monitoring', subset: true, screenshots: ['home'] },
    ]);
    expect(shard(0)['testReport']).toEqual({ status: 'failed', startedAt: 1000, durationMs: 15 });
    expect(JSON.parse(result.stdout)).toMatchObject({
      builds: [
        { status: 'uploaded', screenshots: 2 },
        { status: 'uploaded', screenshots: 1 },
      ],
    });
  });

  it('puts everything in the build of --build-name', async () => {
    await report({ screenshots: [{ name: 'home', body: png(1) }], output: 'a', buildName: 'web' });
    await report({ screenshots: [{ name: 'card', body: png(2) }], output: 'b', buildName: 'ui' });

    const result = await probara(['snap', 'upload', 'a', 'b', '--build-name', 'all']);

    expect(result.exitCode).toBe(0);
    expect(fake.snapBuilds().map(({ name, screenshots }) => [name, screenshots.length])).toEqual([
      ['all', 2],
    ]);
  });

  it('sends no build of a run that took no screenshot, unless it asked for it', async () => {
    await report({ output: 'quiet' });
    await report({ output: 'asked', buildName: 'asked', allowEmpty: true });
    await report({ output: 'skipped', buildName: 'skipped', skipped: true });

    const result = await probara(['snap', 'upload', 'quiet', 'asked', 'skipped']);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(fake.snapBuilds().map(({ name, options }) => [name, options.skipped])).toEqual([
      ['asked', false],
      ['skipped', true],
    ]);
    expect(result.stderr).toContain('[probara] quiet holds no screenshot: nothing was sent');
  });

  it('takes the build names of a second run of the same folder only', async () => {
    await report({ screenshots: [{ name: 'old', body: png(1) }], output: 'snap' });
    await report({ screenshots: [{ name: 'new', body: png(2) }], output: 'snap' });

    await probara(['snap', 'upload', 'snap']);

    expect(fake.snapBuilds()[0]?.screenshots.map(({ name }) => name)).toEqual(['new']);
    expect(readdirSync(join(workspace, 'snap'))).toHaveLength(1);
  });

  it('says which builds it sends, and the package and the run each one is from', async () => {
    const screenshots = [{ name: 'home', body: png(1) }];
    await report({ screenshots, output: 'snap', buildName: 'before' });
    await report({ screenshots, output: 'snap', buildName: 'now', nonce: 'run-1' });
    await report({ screenshots: [{ name: 'card', body: png(2) }], output: 'ui', buildName: 'now' });

    const { stderr } = await probara(['snap', 'upload', 'snap', 'ui']);

    expect(stderr).toMatch(
      /Sending the Snap build "before": snap\/before-[0-9a-f]{12} \(1 file of @probara\/vitest-reporter, a run without a nonce\)/,
    );
    expect(stderr).toMatch(
      /Sending the Snap build "now": snap\/now-[0-9a-f]{12} \(1 file of @probara\/vitest-reporter, the run [0-9a-f]{12}\), ui\/now-[0-9a-f]{12} \(1 file of @probara\/vitest-reporter, a run without a nonce\)/,
    );
  });

  it('refuses the folder of a run that stopped before it wrote its list', async () => {
    await report({
      screenshots: [{ name: 'home', body: png(1) }],
      output: 'snap',
      buildName: 'ui',
    });
    const [own = ''] = readdirSync(join(workspace, 'snap'));
    rmSync(join(workspace, 'snap', own, 'build.probara.json'));

    for (const [directory, named] of [
      ['snap', `snap/${own}`],
      [`snap/${own}`, `snap/${own}`],
      ['.', `./snap/${own}`],
    ] as const) {
      const run = await probara(['snap', 'upload', directory]);
      expect([run.exitCode, fake.requests.length]).toEqual([2, 0]);
      expect(run.stderr).toContain(
        `${named} has no build.probara.json: the run that saved it stopped before the end`,
      );
    }
  });

  it('sends to each build its own image of the same screenshot', async () => {
    const outputBuildNames = ['web', 'admin'];
    for (const [index, buildName] of outputBuildNames.entries()) {
      const screenshots = [{ name: 'home', body: png(index) }];
      await report({ screenshots, output: 'snap', buildName, outputBuildNames });
    }

    expect((await probara(['snap', 'upload', 'snap'])).exitCode).toBe(0);
    const sent = fake.snapBuilds().map(({ name, screenshots }) => [name, screenshots.length]);
    expect(Object.fromEntries(sent)).toEqual({ web: 1, admin: 1 });
    const [one, other] = fake.snapBuilds();
    expect(one?.screenshots[0]?.['sha256']).not.toBe(other?.screenshots[0]?.['sha256']);
  });

  it('compares the build with what its run was compared with, unless the command says another', async () => {
    const screenshots = [{ name: 'home', body: png(1) }];
    await report({
      screenshots,
      output: 'snap',
      baseBranch: 'develop',
      referenceBranch: 'release',
    });

    await probara(['snap', 'upload', 'snap']);
    await probara(['snap', 'upload', 'snap', '--reference-branch', 'next']);

    expect(
      fake.requestsTo('snapCreateBuild').map(({ body }) => {
        const { baseBranch, referenceBranch } = body as Record<string, unknown>;
        return [baseBranch, referenceBranch];
      }),
    ).toEqual([
      ['develop', 'release'],
      ['develop', 'next'],
    ]);
  });

  describe('that is damaged', () => {
    const file = (path: string, content: string | Uint8Array) => {
      mkdirSync(join(workspace, dirname(path)), { recursive: true });
      writeFileSync(join(workspace, path), content);
    };
    const list = (files: unknown, build: unknown = {}) => {
      file('snap/build.probara.json', JSON.stringify({ build, files }));
    };
    const refused = async (message: string) => {
      const run = await probara(['snap', 'upload', 'snap']);
      expect(run.stderr).toContain(message);
      expect(run.exitCode).toBe(2);
      expect(fake.requests).toEqual([]);
    };

    beforeEach(() => {
      file('secret/a.txt', 'secret');
      file('secret/a.png', png(1));
      file('secret.zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]));
      file('snap/home.png', png(2));
    });

    it.each([
      ['../secret/a.txt'],
      ['x/../../secret/a.png'],
      ['..\\secret\\a.txt'],
      ['C:\\secret\\a.txt'],
      ['C:secret.txt'],
      ['\\\\host\\share\\a.txt'],
      ['/etc/hosts'],
    ])('refuses a list that names %s', async (path) => {
      list(['home.png', path]);
      await refused('is outside of snap');
    });

    it('refuses a list or a trace that names a file by its absolute path', async () => {
      list([join(workspace, 'secret/a.png')]);
      await refused('is outside of snap');
      list(['home.png']);
      for (const trace of ['../secret.zip', join(workspace, 'secret.zip'), '..\\secret.zip']) {
        file('snap/home.png.probara.json', JSON.stringify({ trace }));
        await refused('is outside of snap');
      }
    });

    it('ignores a link nobody names, as the ones of node_modules', async () => {
      mkdirSync(join(workspace, 'snap/node_modules'));
      symlinkSync(join(workspace, 'secret'), join(workspace, 'snap/node_modules/linked'));
      symlinkSync(join(workspace, 'secret/a.png'), join(workspace, 'snap/linked.png'));

      const run = await probara(['snap', 'upload', 'snap']);

      expect(run.exitCode, run.stderr).toBe(0);
      expect(fake.snapBuilds()[0]?.screenshots.map(({ name }) => name)).toEqual(['home']);
    });

    it('refuses a link out of the folder in any part of a path it is told', async () => {
      const link = (target: string, path: string) => {
        symlinkSync(join(workspace, target), join(workspace, 'snap', path));
      };
      link('secret', 'folder');
      list(['folder/a.txt']);
      await refused('is outside of snap');
      list([]);
      file('snap/home.png.probara.json', '{"trace":"folder/../folder/a.png"}');
      await refused('is outside of snap');
      rmSync(join(workspace, 'snap/home.png.probara.json'));

      file('secret/side.json', '{"name":"stolen"}');
      link('secret/side.json', 'home.png.probara.json');
      await refused('is outside of snap');
    });

    it('refuses a pattern of --files that leaves the folder', async () => {
      const run = await probara(['snap', 'upload', 'snap', '--files', '../secret/*.png']);
      expect([run.exitCode, fake.requests.length]).toEqual([2, 0]);
      expect(run.stderr).toContain('is outside of snap');
    });

    it('takes a folder that is a link itself, and a link that stays inside', async () => {
      symlinkSync(join(workspace, 'snap'), join(workspace, 'alias'));
      symlinkSync(join(workspace, 'snap/home.png'), join(workspace, 'snap/same.png'));
      const run = await probara(['snap', 'upload', 'alias']);
      expect(run.exitCode, run.stderr).toBe(0);
    });

    it('refuses a file a list or a .probara.json names that is missing', async () => {
      list(['home.png', 'gone.png']);
      await refused('snap/gone.png is missing');
      list(['home.png']);
      file('snap/home.png.probara.json', '{"trace":"traces/gone.zip"}');
      await refused('snap/traces/gone.zip is missing');
    });

    it.each([
      ['no JSON', '{"build":'],
      ['no files', '{"build":{}}'],
      ['a file that is no text', '{"build":{},"files":[7]}'],
      ['a build of a wrong type', '{"build":{"buildName":7},"files":[]}'],
    ])('refuses a list with %s', async (_case, content) => {
      file('snap/build.probara.json', content);
      await refused('snap/build.probara.json is not the list of a build a run saved');
    });
  });

  it('exits 1 when one of the builds is refused, and sends the others', async () => {
    await report({
      screenshots: [{ name: 'home', body: png(1) }],
      output: 'a',
      buildName: 'x'.repeat(101),
    });
    await report({ screenshots: [{ name: 'card', body: png(2) }], output: 'b', buildName: 'ui' });

    const result = await probara(['snap', 'upload', 'a', 'b']);

    expect(result.exitCode).toBe(1);
    expect(fake.snapBuilds().map(({ name }) => name)).toEqual(['ui']);
  });
});

describe('probara snap upload --allow-empty', () => {
  it('sends the build of a directory without screenshots, by the flag or its variable', async () => {
    mkdirSync(join(workspace, 'empty'));

    const refused = await probara(['snap', 'upload', 'empty']);
    const byFlag = await probara(['snap', 'upload', 'empty', '--allow-empty']);
    const byVariable = await probara(
      ['snap', 'upload', 'empty'],
      env({ PROBARA_SNAP_ALLOW_EMPTY: 'true' }),
    );
    const missing = await probara(['snap', 'upload', 'nowhere', '--allow-empty']);

    expect([refused, byFlag, byVariable, missing].map((run) => run.exitCode)).toEqual([2, 0, 0, 2]);
    expect(refused.stderr).toContain('pass --allow-empty to send the build all the same');
    expect(fake.snapBuilds().map(({ jobStatus, screenshots }) => [jobStatus, screenshots])).toEqual(
      [
        ['progress', []],
        ['progress', []],
      ],
    );
  });
});

describe('probara snap upload --diff', () => {
  it('compares every image of the build this way, unless its .probara.json says another', async () => {
    mkdirSync(join(workspace, 'shots'));
    writeFileSync(join(workspace, 'shots/a.png'), png(1));
    writeFileSync(join(workspace, 'shots/b.png'), png(2));
    writeFileSync(join(workspace, 'shots/b.png.probara.json'), '{"diff":"strict"}');
    const detectors = { detectors: [{ colorThreshold: 0.1, minDiffArea: '20px' }] };

    const preset = await probara(['snap', 'upload', 'shots', '--diff', 'tolerant']);
    const own = await probara(['snap', 'upload', 'shots', '--diff', JSON.stringify(detectors)]);
    const wrong = await probara(['snap', 'upload', 'shots', '--diff', 'loose']);

    expect([preset, own, wrong].map((run) => run.exitCode)).toEqual([0, 0, 2]);
    expect(fake.snapBuilds().map(({ screenshots }) => screenshots.map(({ diff }) => diff))).toEqual(
      [
        ['tolerant', 'strict'],
        [detectors, 'strict'],
      ],
    );
    expect(wrong.stderr).toContain('[probara] --diff must be strict, sensitive, standard');
  });

  it('writes nothing in the folder when PROBARA_SNAP_OUTPUT is still set', async () => {
    mkdirSync(join(workspace, 'shots'));
    writeFileSync(join(workspace, 'shots/a.png'), png(1));

    const result = await probara(
      ['snap', 'upload', 'shots'],
      env({ PROBARA_SNAP_OUTPUT: 'elsewhere' }),
    );

    expect(result.exitCode).toBe(0);
    expect(fake.snapBuilds()).toHaveLength(1);
    expect(existsSync(join(workspace, 'elsewhere'))).toBe(false);
  });
});
