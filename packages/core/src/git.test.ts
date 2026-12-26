import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findRepositoryRoot, readGitFacts, repositoryOf } from './git.js';

describe('repositoryOf', () => {
  it.each([
    ['https://github.com/acme/shop.git', 'acme/shop'],
    ['https://github.com/acme/shop', 'acme/shop'],
    ['git@github.com:acme/shop.git', 'acme/shop'],
    ['ssh://git@gitlab.acme.test:2222/platform/web/shop.git', 'platform/web/shop'],
    ['https://dev.azure.com/acme/Shop/_git/web', 'acme/Shop/web'],
    ['https://acme@dev.azure.com/acme/Shop/_git/web', 'acme/Shop/web'],
    ['git@ssh.dev.azure.com:v3/acme/Shop/web', 'acme/Shop/web'],
  ])('reads %s as %s', (url, repository) => {
    expect(repositoryOf(url)).toBe(repository);
  });

  it('never keeps the credentials of the URL', () => {
    expect(repositoryOf('https://gitlab-ci-token:s3cret@gitlab.com/acme/shop.git')).toBe(
      'acme/shop',
    );
    expect(repositoryOf('https://x-token:s3cret@example.test')).toBeUndefined();
  });

  it.each([
    '',
    undefined,
    '/srv/git/shop.git',
    'C:\\repos\\shop',
    'file:///srv/git/shop.git',
    '../shop',
  ])('reads no repository from %j', (url) => {
    expect(repositoryOf(url)).toBeUndefined();
  });
});

describe('the checkout', () => {
  let dir: string;
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'probara-core-git-')));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function commit(): string {
    git('init', '--quiet', '--initial-branch=feat/cart');
    git(
      '-c',
      'user.name=Ana Ruiz',
      '-c',
      'user.email=ana@example.com',
      'commit',
      '--quiet',
      '--allow-empty',
      '-m',
      'x',
    );
    return git('rev-parse', 'HEAD');
  }

  it('reads the branch, commit, author and repository', async () => {
    const sha = commit();
    git('remote', 'add', 'origin', 'https://user:s3cret@github.com/acme/shop.git');
    expect(await readGitFacts(dir)).toEqual({
      branch: 'feat/cart',
      commit: sha,
      commitAuthor: 'Ana Ruiz',
      repository: 'acme/shop',
    });
  });

  it('reads no branch from a detached HEAD', async () => {
    const sha = commit();
    git('checkout', '--quiet', '--detach');
    expect(await readGitFacts(dir)).toEqual({ commit: sha, commitAuthor: 'Ana Ruiz' });
  });

  it('answers nothing outside a checkout, or in a folder that does not exist', async () => {
    expect(await readGitFacts(dir)).toEqual({});
    expect(await readGitFacts(join(dir, 'missing'))).toEqual({});
  });

  it('finds the root from a nested folder', () => {
    expect(findRepositoryRoot(dir)).toBeUndefined();
    commit();
    mkdirSync(join(dir, 'packages', 'web'), { recursive: true });
    expect(findRepositoryRoot(join(dir, 'packages', 'web'))).toBe(dir);
  });
});
