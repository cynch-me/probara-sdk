/** The environment of a GitHub Actions job that runs for a pull request, with its event in a file. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The job of a pull request of `acme/shop` whose branch is in `head`, by default a fork: GitHub gives
 * a fork a token of its own, and no secret.
 */
export function pullRequestJobEnv(head = 'octocat/shop') {
  const dir = mkdtempSync(join(tmpdir(), 'probara-fork-job-'));
  process.once('exit', () => {
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, 'event.json');
  writeFileSync(
    path,
    JSON.stringify({ number: 12, pull_request: { head: { repo: { full_name: head } } } }),
  );
  return {
    PROBARA_API_TOKEN: '',
    GITHUB_ACTIONS: 'true',
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: path,
    GITHUB_REPOSITORY: 'acme/shop',
    GITHUB_RUN_ID: '4242',
    GITHUB_TOKEN: 'ghs_job',
  };
}
