/**
 * What a reporter reads from the git checkout it runs in: the repository root (what test files are
 * relative to in Probara), and the branch, commit, author and repository the CI did not say. Node
 * only. Everything here is optional: without git, or outside a checkout, there is simply less to
 * send.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { REPOSITORY_PATH_PATTERN } from './limits.js';

/** What the checkout tells about the code under test. */
export interface GitFacts {
  branch?: string;
  commit?: string;
  commitAuthor?: string;
  /** `owner/name` (or a longer path), from the URL of the `origin` remote. */
  repository?: string;
}

/** Reads the facts of the checkout `cwd` is in. Never rejects. */
export type GitReader = (cwd: string) => Promise<GitFacts>;

const GIT_TIMEOUT_MS = 120_000;
const FACT_TIMEOUT_MS = 5000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * Runs git with `args` in `cwd` and resolves its stdout; rejects when git fails, is missing or takes longer than
 * `timeoutMs`, which a request to the remote gives.
 */
export type GitRunner = (
  args: readonly string[],
  cwd: string,
  timeoutMs?: number,
) => Promise<string>;

/**
 * git from the PATH, without a shell, never prompting for credentials. Only a fetch reaches the
 * remote: a read of a partial clone does not download the objects it lacks.
 */
export const runGit: GitRunner = (args, cwd, timeoutMs = GIT_TIMEOUT_MS) =>
  new Promise((resolve, reject) => {
    execFile(
      'git',
      [...args],
      {
        cwd,
        timeout: Math.min(timeoutMs, GIT_TIMEOUT_MS),
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          ...(args[0] === 'fetch' ? {} : { GIT_NO_LAZY_FETCH: '1' }),
        },
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        const failure: Error = Object.assign(error, { stderr });
        reject(failure);
      },
    );
  });

/** The output of git, trimmed; `undefined` when it fails, says nothing or is missing. */
async function git(cwd: string, args: readonly string[]): Promise<string | undefined> {
  try {
    const text = (await runGit(args, cwd, FACT_TIMEOUT_MS)).trim();
    return text === '' ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * The path of a remote URL, `owner/name`: without its protocol, credentials, host and `.git`.
 * `undefined` for a local path or a URL that names no `owner/name`. The credentials a CI puts in the
 * URL (`https://x-token:<secret>@host/...`) never get past this function.
 */
export function repositoryOf(remote: string | undefined): string | undefined {
  const url = remote?.trim() ?? '';
  const path =
    /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i.exec(url)?.[1] ??
    // scp-like: git@host:owner/name.git (a single letter before the colon is a Windows drive).
    /^(?:[^/@]+@)?[^/:@]{2,}:(?!\/\/)(.+)$/.exec(url)?.[1];
  if (path === undefined || /^file:/i.test(url)) return undefined;
  const segments = path
    .replace(/[?#].*$/, '')
    .split('/')
    .filter((segment) => segment !== '');
  // Azure Repos: https://dev.azure.com/<org>/<project>/_git/<name>, git@ssh.dev.azure.com:v3/...
  const azure = /(?:dev\.azure|visualstudio)\.com/i.test(url);
  const named = segments.filter(
    (segment, index) => !(azure && (segment === '_git' || (index === 0 && segment === 'v3'))),
  );
  const repository = named.join('/').replace(/\.git$/i, '');
  return repository.length <= 255 && REPOSITORY_PATH_PATTERN.test(repository)
    ? repository
    : undefined;
}

/** The facts of a checkout, asked to git itself. */
export const readGitFacts: GitReader = async (cwd) => {
  const [head, branch, remote] = await Promise.all([
    git(cwd, ['log', '-1', '--no-show-signature', '--format=%H%n%an']),
    // Fails on a detached HEAD, which has no branch.
    git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
    git(cwd, ['config', '--get', 'remote.origin.url']),
  ]);
  const [commit, author] = head?.split(/\r?\n/) ?? [];
  const repository = repositoryOf(remote);
  return {
    ...(branch === undefined ? {} : { branch }),
    ...(commit === undefined ? {} : { commit }),
    ...(author === undefined || author === '' ? {} : { commitAuthor: author }),
    ...(repository === undefined ? {} : { repository }),
  };
};

/** The root of the checkout `directory` is in (the nearest folder with a `.git`), if any. */
export function findRepositoryRoot(directory: string): string | undefined {
  for (let current = resolve(directory); ; current = dirname(current)) {
    // A worktree and a submodule have a .git file instead of a folder.
    if (existsSync(join(current, '.git'))) return current;
    if (dirname(current) === current) return undefined;
  }
}
