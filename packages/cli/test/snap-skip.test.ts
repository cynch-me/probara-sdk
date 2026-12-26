import { tmpdir } from 'node:os';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configuredEnv, runCli, TOKEN, type CliRun } from './support/run-cli.js';

const COMMIT = 'a'.repeat(40);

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
    PROBARA_BRANCH: 'docs/readme',
    ...extra,
  });
}

async function probara(args: readonly string[], variables = env()): Promise<CliRun> {
  const run = await runCli(args, { env: variables, cwd: tmpdir() });
  expect(run.stdout + run.stderr).not.toContain(TOKEN);
  return run;
}

describe('probara snap skip', () => {
  it('sends a build that passes without screenshots, of the commit and the pull request', async () => {
    const result = await probara([
      ...['snap', 'skip', '--build-name', 'storybook', '--pull-request', '12'],
      '--json',
    ]);

    expect(result.exitCode).toBe(0);
    const [build] = fake.snapBuilds();
    expect(build).toMatchObject({
      name: 'storybook',
      commit: COMMIT,
      branch: 'docs/readme',
      pullRequestNumber: 12,
      options: { skipped: true },
      jobStatus: 'complete',
    });
    expect(result.stderr).toContain('[probara] Skipped the Snap build #1: ');
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'skipped',
      build: { ulid: build?.ulid, jobStatus: 'complete' },
    });
  });

  it('exits 1 when Probara refuses it, 2 without a commit, and 0 while reporting is off', async () => {
    fake.fail('snapCreateBuild', { status: 403, body: { error: { code: 'forbidden' } } });
    const refused = await probara(['snap', 'skip']);
    const noCommit = await probara(['snap', 'skip'], env({ PROBARA_COMMIT: undefined }));
    const extra = await probara(['snap', 'skip', 'screenshots']);
    const disabled = await probara(['snap', 'skip'], env({ PROBARA_ENABLED: 'false' }));

    expect([refused, noCommit, extra, disabled].map((run) => run.exitCode)).toEqual([1, 2, 2, 0]);
    expect(noCommit.stderr).toContain('[probara] The commit is not known');
    expect(extra.stderr).toContain('[probara] Unexpected argument "screenshots"');
    expect(fake.requestsTo('snapCreateBuild')).toHaveLength(1);
  });
});

describe('probara snap finalize --skip-if-empty', () => {
  it('sends a skipped build when no job sent the build, and finalizes the one it finds', async () => {
    const finalize = ['snap', 'finalize', '--nonce', 'pipeline-9'];
    const missing = await probara(finalize);
    const skipped = await probara([...finalize, '--skip-if-empty', '--json']);

    expect([missing.exitCode, skipped.exitCode]).toEqual([1, 0]);
    expect(fake.snapBuilds()).toMatchObject([{ options: { skipped: true }, commit: COMMIT }]);
    expect(skipped.stderr).toContain('Skipped the Snap build #1');
    expect(skipped.stderr).not.toContain('Could not finalize');
    expect(JSON.parse(skipped.stdout)).toMatchObject({ status: 'skipped' });
  });

  it('exits 1 on any other refusal, without a skipped build', async () => {
    fake.fail('snapFinalizeBuildByNonce', {
      status: 409,
      body: { error: { code: 'conflict', message: 'no shard is finalized' } },
    });
    const result = await probara(['snap', 'finalize', '--nonce', 'n', '--skip-if-empty']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('no shard is finalized');
    expect(fake.snapBuilds()).toEqual([]);
  });
});
