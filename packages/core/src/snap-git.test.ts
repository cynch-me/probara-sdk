import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Logger } from './logger.js';
import { runGit, type GitRunner } from './git.js';
import { snapParentCommits, type SnapParentCommitsInput } from './snap-git.js';

const scratch = mkdtempSync(join(tmpdir(), 'probara-core-snap-git-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Probara',
  GIT_AUTHOR_EMAIL: 'snap@probara.test',
  GIT_COMMITTER_NAME: 'Probara',
  GIT_COMMITTER_EMAIL: 'snap@probara.test',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
}

const silent: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/** A runner around the real git that records every argument list it is given. */
function recording(inner: GitRunner = runGit) {
  const calls: string[][] = [];
  const runner: GitRunner = (args, cwd) => {
    calls.push([...args]);
    return inner(args, cwd);
  };
  return { runner, calls };
}

/**
 * Appends `count` commits to `branch` (from `from`, else a new root) in one fast-import, and
 * returns their SHAs, oldest first.
 */
function commits(repo: string, branch: string, count: number, from?: string): string[] {
  const lines: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const content = `${branch} ${index}\n`;
    lines.push(
      `commit refs/heads/${branch}`,
      `mark :${index + 1}`,
      `committer Probara <snap@probara.test> ${1_700_000_000 + index} +0000`,
      `data ${Buffer.byteLength(`${branch} ${index}`)}`,
      `${branch} ${index}`,
    );
    if (index === 0 && from !== undefined) lines.push(`from ${from}`);
    if (index > 0) lines.push(`from :${index}`);
    lines.push(`M 644 inline file.txt`, `data ${Buffer.byteLength(content)}`, content);
  }
  execFileSync('git', ['fast-import', '--quiet'], {
    cwd: repo,
    env: GIT_ENV,
    input: `${lines.join('\n')}\n`,
  });
  return git(repo, 'rev-list', '--reverse', `refs/heads/${branch}`).split('\n').slice(-count);
}

let origin = '';
let main: string[] = [];
let feature: string[] = [];
let orphan: string[] = [];
let long: string[] = [];
let old: string[] = [];
let locks = 0;

/** A clone of the origin: shallow (`--depth 1`) unless `full`. */
function cloneOf(name: string, branch: string, full = false): string {
  const dir = join(scratch, name);
  execFileSync(
    'git',
    [
      'clone',
      '--quiet',
      ...(full ? [] : ['--depth', '1']),
      '--branch',
      branch,
      `file://${origin}`,
      dir,
    ],
    { env: GIT_ENV },
  );
  return dir;
}

beforeAll(() => {
  origin = join(scratch, 'origin.git');
  git(scratch, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
  git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  main = commits(origin, 'main', 320);
  feature = commits(origin, 'feature', 250, main[305]);
  orphan = commits(origin, 'unrelated', 3);
  long = commits(origin, 'long', 5200);
  old = commits(origin, 'old', 2, long[1000]);
}, 60_000);

describe('snapParentCommits', { timeout: 20_000 }, () => {
  it('starts at the merge base of the head and its base branch, deepening a shallow clone', async () => {
    const clone = cloneOf('pull-request', 'feature');
    const parents = await snapParentCommits({
      cwd: clone,
      commit: feature.at(-1) as string,
      branch: 'feature',
      baseBranch: 'main',
      git: recording().runner,
      logger: silent,
    });
    expect(parents?.[0]).toBe(main[305]);
    expect(parents?.[1]).toBe(main[304]);
    expect(parents).toHaveLength(306);
  });

  it('starts at the merge base from the merge commit checkout of a pull request, which lacks the head', async () => {
    const clone = cloneOf('merge-checkout', 'main');
    const parents = await snapParentCommits({
      cwd: clone,
      commit: feature.at(-1) as string,
      branch: 'feature',
      baseBranch: 'main',
      git: recording().runner,
      logger: silent,
    });
    expect(parents?.slice(0, 2)).toEqual([main[305], main[304]]);
  });

  it('fetches nothing for a commit the checkout does not hold', async () => {
    const clone = cloneOf('unknown-commit', 'main');
    const { runner, calls } = recording();
    await expect(
      snapParentCommits({
        cwd: clone,
        commit: 'f'.repeat(40),
        branch: 'main',
        git: runner,
        logger: silent,
      }),
    ).resolves.toBeUndefined();
    expect(calls.filter((args) => args[0] === 'fetch')).toEqual([]);
  });

  it('starts at the merge base in a full clone too, and leaves the clone whole', async () => {
    const clone = cloneOf('full', 'feature', true);
    const parents = await snapParentCommits({
      cwd: clone,
      commit: feature.at(-1) as string,
      branch: 'feature',
      baseBranch: 'main',
      git: recording().runner,
      logger: silent,
    });
    expect(parents?.slice(0, 2)).toEqual([main[305], main[304]]);
    expect(git(clone, 'rev-parse', '--is-shallow-repository')).toBe('false');
  });

  const depthsOf = (calls: readonly string[][]) =>
    calls
      .filter((args) => args[0] === 'fetch')
      .map((args) => Number(args.find((arg) => arg.startsWith('--depth='))?.slice(8)));

  it('sends as many commits as Probara takes, and deepens a shallow clone step by step up to them', async () => {
    const input = { commit: main.at(-1) as string, branch: 'main', logger: silent };
    const whole = await snapParentCommits({
      ...input,
      cwd: cloneOf('all-history', 'main', true),
      git: recording().runner,
    });
    expect(whole).toEqual([...main].reverse());

    const { runner, calls } = recording();
    const shallow = await snapParentCommits({
      ...input,
      cwd: cloneOf('shallow-history', 'main'),
      git: runner,
    });
    expect(shallow).toHaveLength(320);
    expect(depthsOf(calls)).toEqual([1000]);

    const deep = recording();
    const most = await snapParentCommits({
      ...input,
      ...{ commit: long.at(-1) as string, branch: 'long', baseBranch: 'long' },
      cwd: cloneOf('long-history', 'long'),
      git: deep.runner,
    });
    expect(most).toEqual([...long].reverse().slice(0, 5000));
    expect(depthsOf(deep.calls)).toEqual([1000, 2000, 3500, 5000]);
  });

  it('finds a merge base thousands of commits away', async () => {
    const parents = await snapParentCommits({
      cwd: cloneOf('old-branch', 'old'),
      commit: old.at(-1) as string,
      branch: 'old',
      baseBranch: 'long',
      git: recording().runner,
      logger: silent,
    });
    expect(parents).toHaveLength(1001);
    expect(parents?.[0]).toBe(long[1000]);
  });

  it('keeps what it has when deepening the clone takes a minute, or origin stops answering', async () => {
    const input = {
      commit: long.at(-1) as string,
      branch: 'long',
      baseBranch: 'long',
      logger: silent,
    };
    let clock = 0;
    const slow = recording();
    const inTime = await snapParentCommits({
      ...input,
      cwd: cloneOf('slow', 'long'),
      git: (args, cwd) => {
        if (args[0] === 'fetch') clock += 40_000;
        return slow.runner(args, cwd);
      },
      now: () => clock,
    });
    expect(depthsOf(slow.calls)).toEqual([1000, 2000]);
    expect(inTime).toHaveLength(2000);

    const refused = await snapParentCommits({
      ...input,
      cwd: cloneOf('refused', 'long'),
      git: (args, cwd) =>
        args.includes('--depth=2000')
          ? Promise.reject(new Error('the remote end hung up'))
          : runGit(args, cwd),
    });
    expect(refused).toHaveLength(1000);
  });

  it('gives each request to origin only what is left of the minute, and starts none after it', async () => {
    let clock = 0;
    const given: (number | undefined)[] = [];
    const parents = await snapParentCommits({
      commit: long.at(-1) as string,
      branch: 'long',
      baseBranch: 'long',
      logger: silent,
      cwd: cloneOf('hanging', 'long'),
      git: (args, cwd, timeoutMs) => {
        if (args[0] !== 'fetch') return runGit(args, cwd);
        given.push(timeoutMs);
        clock += Math.min(45_000, timeoutMs ?? 120_000);
        return Promise.reject(new Error('timed out'));
      },
      now: () => clock,
    });

    expect(given).toEqual([60_000, 15_000]);
    expect(parents).toEqual([long.at(-1)]);
  });

  it('stops a git that takes longer than the time it has', async () => {
    const began = Date.now();
    const waits = ['-c', 'alias.wait=!sleep 5', 'wait'];
    await expect(runGit(waits, scratch, 200)).rejects.toThrow();
    expect(Date.now() - began).toBeLessThan(4_000);
  });

  it('reads the history of a repository whose commits are SHA-256', async () => {
    const repo = join(scratch, 'sha256');
    git(scratch, 'init', '--quiet', '--object-format=sha256', '--initial-branch=main', repo);
    const all = commits(repo, 'main', 3);
    expect(all[2]).toHaveLength(64);
    const input = { cwd: repo, commit: all[2] as string, baseBranch: 'main', logger: silent };

    expect(await snapParentCommits({ ...input, branch: 'main' })).toEqual([...all].reverse());
  });

  it('starts at the commit itself on a push without a base branch (the default branch)', async () => {
    const clone = cloneOf('push', 'main');
    const parents = await snapParentCommits({
      cwd: clone,
      commit: main.at(-1) as string,
      branch: 'main',
      git: recording().runner,
      logger: silent,
    });
    expect(parents?.slice(0, 3)).toEqual([main[319], main[318], main[317]]);
    expect(parents).toHaveLength(320);
  });

  it('starts at the merge base with the default branch for a branch without a pull request', async () => {
    const parentsOf = (clone: string, input: Partial<SnapParentCommitsInput> = {}) =>
      snapParentCommits({
        cwd: clone,
        commit: feature.at(-1) as string,
        branch: 'feature',
        git: recording().runner,
        logger: silent,
        ...input,
      });

    const remoteHead = cloneOf('remote-head', 'feature');
    git(remoteHead, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    expect((await parentsOf(remoteHead))?.[0]).toBe(main[305]);

    const asked = cloneOf('asked-head', 'feature');
    git(asked, 'remote', 'set-head', 'origin', '--delete');
    expect((await parentsOf(asked))?.[0]).toBe(main[305]);

    const named = cloneOf('named-default', 'feature');
    git(named, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/unrelated');
    expect((await parentsOf(named, { defaultBranch: 'main' }))?.[0]).toBe(main[305]);
  });

  it('never starts at the own commits of a pull request whose branch is named like its base', async () => {
    const clone = cloneOf('fork-main', 'feature');
    const parents = await snapParentCommits({
      cwd: clone,
      commit: feature.at(-1) as string,
      branch: 'main',
      baseBranch: 'main',
      pullRequest: true,
      git: recording().runner,
      logger: silent,
    });
    expect(parents?.[0]).toBe(main[305]);
  });

  it('starts at the first parent of the test merge the CI checked out', async () => {
    const head = feature.at(-1) as string;
    const target = main.at(-1) as string;
    const tree = git(origin, 'rev-parse', `${target}^{tree}`);
    const merge = git(origin, 'commit-tree', tree, '-p', target, '-p', head, '-m', 'merge');
    git(origin, 'update-ref', 'refs/pull/17/merge', merge);
    const clone = cloneOf('test-merge', 'main');
    git(clone, 'fetch', '--quiet', '--depth', '1', 'origin', 'refs/pull/17/merge');
    git(clone, 'checkout', '--quiet', 'FETCH_HEAD');
    const input = {
      commit: head,
      branch: 'feature',
      baseBranch: 'main',
      pullRequest: true,
      testMerge: merge,
      logger: silent,
    };

    const parents = await snapParentCommits({ ...input, cwd: clone, git: recording().runner });
    expect(parents?.slice(0, 2)).toEqual([main[319], main[318]]);
    expect(parents).toHaveLength(320);

    const atHead = cloneOf('test-merge-head', 'feature');
    const own = await snapParentCommits({ ...input, cwd: atHead, git: recording().runner });
    expect(own?.[0]).toBe(main[305]);
  });

  it('takes the head from its branch when origin gives no commit by its SHA', async () => {
    const clone = cloneOf('no-sha', 'main');
    const refusing: GitRunner = (args, cwd) =>
      args[0] === 'fetch' && args.some((arg) => /^[0-9a-f]{40}/.test(arg))
        ? Promise.reject(new Error('Server does not allow request for unadvertised object'))
        : runGit(args, cwd);
    const parents = await snapParentCommits({
      cwd: clone,
      commit: feature.at(-1) as string,
      branch: 'feature',
      baseBranch: 'main',
      git: refusing,
      logger: silent,
    });
    expect(parents?.[0]).toBe(main[305]);
  });

  describe('when the history cannot be read', () => {
    const warnings = async (input: Partial<SnapParentCommitsInput>, times = 1) => {
      const lines: string[] = [];
      const runner = recording(input.git).runner;
      for (let time = 0; time < times; time += 1) {
        await expect(
          snapParentCommits({
            cwd: scratch,
            commit: feature.at(-1) as string,
            branch: 'feature',
            ...input,
            git: runner,
            logger: { ...silent, warn: (message) => lines.push(message) },
          }),
        ).resolves.toBeUndefined();
      }
      return lines;
    };

    it('warns once that the build has no baseline, and why', async () => {
      const outside = mkdtempSync(join(tmpdir(), 'probara-core-snap-norepo-'));
      try {
        expect(await warnings({ cwd: outside }, 2)).toEqual([
          'The Snap build may get no baseline to compare with: git is missing or this is no git checkout: upload from the checkout of the repository',
        ]);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
      expect(
        await warnings({ cwd: cloneOf('no-base', 'feature'), baseBranch: 'unrelated' }),
      ).toEqual([
        'The Snap build may get no baseline to compare with: feature and unrelated share no commit in the git history: check the base branch, or fetch the whole history (fetch-depth: 0 in actions/checkout)',
      ]);
    });

    it('asks for the base branch when nothing names the default one', async () => {
      const clone = cloneOf('no-default', 'feature');
      git(clone, 'remote', 'remove', 'origin');
      expect(await warnings({ cwd: clone })).toEqual([
        'The Snap build may get no baseline to compare with: the default branch of the repository is not known: set PROBARA_SNAP_BASE_BRANCH',
      ]);
    });
  });

  it('never lets a read fetch the missing objects of a partial clone', async () => {
    const lazy = (command: string) =>
      runGit(['-c', `alias.probe=!echo "${command}=$GIT_NO_LAZY_FETCH"`, 'probe'], origin);
    expect((await lazy('log')).trim()).toBe('log=1');
  });

  it('starts at the head when the base branch is the branch itself', async () => {
    const clone = cloneOf('push-base', 'main');
    const parents = await snapParentCommits({
      cwd: clone,
      commit: main.at(-1) as string,
      branch: 'main',
      baseBranch: 'main',
      git: recording().runner,
      logger: silent,
    });
    expect(parents?.[0]).toBe(main[319]);
  });

  it('passes every branch and commit to git after --end-of-options', async () => {
    const clone = cloneOf('argv', 'feature');
    const { runner, calls } = recording();
    const head = feature.at(-1) as string;
    await snapParentCommits({
      cwd: clone,
      commit: head,
      branch: 'feature',
      baseBranch: 'main',
      git: runner,
      logger: silent,
    });
    const names = (arg: string) =>
      arg === 'main' ||
      arg.startsWith('feature') ||
      arg.startsWith('main:') ||
      /^[0-9a-f]{40}/.test(arg) ||
      arg.startsWith('refs/');
    const named = calls.filter((args) => args.some(names));
    expect(named.map((args) => args[0])).toEqual(
      expect.arrayContaining(['fetch', 'merge-base', 'log', 'rev-parse']),
    );
    for (const args of named) {
      const end = args.indexOf('--end-of-options');
      expect(end, args.join(' ')).toBeGreaterThanOrEqual(0);
      args.forEach((arg, index) => {
        if (names(arg)) expect(index, args.join(' ')).toBeGreaterThan(end);
      });
    }
  });

  it('never lets a branch named like an option reach git as one, and sends nothing for it', async () => {
    const clone = cloneOf('hostile', 'feature');
    const marker = join(scratch, 'pwned');
    const { runner, calls } = recording();
    const hostile = `--upload-pack=touch ${marker}`;
    const parents = await snapParentCommits({
      cwd: clone,
      commit: feature.at(-1) as string,
      branch: 'feature',
      baseBranch: hostile,
      git: runner,
      logger: silent,
    });
    expect(parents).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
    expect(calls.some((args) => args.some((arg) => arg.includes(hostile)))).toBe(false);
  });

  it('sends nothing when git is missing', async () => {
    const missing: GitRunner = () =>
      Promise.reject(Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }));
    await expect(
      snapParentCommits({
        cwd: scratch,
        commit: main[0] as string,
        branch: 'main',
        git: missing,
        logger: silent,
      }),
    ).resolves.toBeUndefined();
  });

  it('sends nothing outside a git repository', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'probara-core-snap-norepo-'));
    try {
      await expect(
        snapParentCommits({
          cwd: dir,
          commit: main[0] as string,
          branch: 'feature',
          baseBranch: 'main',
          git: recording().runner,
          logger: silent,
        }),
      ).resolves.toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends nothing when the base branch cannot be fetched nor found locally', async () => {
    const clone = cloneOf('offline', 'feature');
    git(clone, 'remote', 'set-url', 'origin', `file://${join(scratch, 'gone.git')}`);
    await expect(
      snapParentCommits({
        cwd: clone,
        commit: feature.at(-1) as string,
        branch: 'feature',
        baseBranch: 'main',
        git: recording().runner,
        logger: silent,
      }),
    ).resolves.toBeUndefined();
  });

  it('sends nothing when the head and its base branch share no history', async () => {
    const clone = cloneOf('unrelated', 'feature');
    await expect(
      snapParentCommits({
        cwd: clone,
        commit: feature.at(-1) as string,
        branch: 'feature',
        baseBranch: 'unrelated',
        git: recording().runner,
        logger: silent,
      }),
    ).resolves.toBeUndefined();
    expect(orphan).toHaveLength(3);
  });

  it.each([
    ["fatal: Unable to create '/repo/.git/shallow.lock': File exists."],
    ['fatal: shallow file has changed since we read it'],
    ["error: cannot lock ref 'refs/probara/snap/head': is at a1 but expected b2"],
  ])('retries a fetch that meets another git process: %s', async (stderr) => {
    locks += 1;
    const clone = cloneOf(`locked-${locks}`, 'feature');
    let locked = 1;
    const { runner, calls } = recording((args, cwd) => {
      if (args[0] === 'fetch' && locked > 0) {
        locked -= 1;
        return Promise.reject(
          Object.assign(new Error('Command failed: git fetch'), {
            stderr,
          }),
        );
      }
      return runGit(args, cwd);
    });
    const parents = await snapParentCommits({
      cwd: clone,
      commit: feature.at(-1) as string,
      branch: 'feature',
      baseBranch: 'main',
      git: runner,
      logger: silent,
      sleep: () => Promise.resolve(),
    });
    expect(parents?.[0]).toBe(main[305]);
    const fetches = calls.filter((args) => args[0] === 'fetch');
    expect(fetches[1]).toEqual(fetches[0]);
  });

  it('reads the history once per commit, branch and base branch', async () => {
    const clone = cloneOf('once', 'main');
    const { runner, calls } = recording();
    const input = {
      cwd: clone,
      commit: main.at(-1) as string,
      branch: 'main',
      git: runner,
      logger: silent,
    };
    const first = await snapParentCommits(input);
    const count = calls.length;
    await expect(snapParentCommits(input)).resolves.toEqual(first);
    expect(calls).toHaveLength(count);
  });
});
