/**
 * The setups behind `scenario: <id>` in output and sent blocks. The command comes from the block;
 * a scenario only says what the environment and the fake Probara look like.
 */
import { execFileSync } from 'node:child_process';
import type { FakeProbara } from '@probara/test-support/fake-probara';

export interface Scenario {
  /** Merged over the configured job's environment; `undefined` removes a variable. */
  env?: Record<string, string | undefined>;
  setup?: (fake: FakeProbara) => void;
  /** The job runs in a git checkout, whose commit it builds. */
  checkout?: boolean;
}

/** The variables of the job of `scenario` in `dir`, which becomes its checkout when it has one. */
export function scenarioEnv(scenario: Scenario | undefined, dir: string): Scenario['env'] {
  if (scenario?.checkout !== true) return scenario?.env;
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const identity = ['-c', 'user.name=Probara', '-c', 'user.email=docs@probara.test'];
  git('init', '--quiet', '--initial-branch=main');
  git(...identity, 'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'docs');
  return { ...scenario.env, GITHUB_SHA: git('rev-parse', 'HEAD') };
}

/**
 * An error body whose message stands for whatever Probara says: the docs never quote a server
 * message the fake made up.
 */
function probaraError(code: string) {
  return { error: { code, message: '<message from Probara>' } };
}

const GITHUB_JOB = {
  GITHUB_ACTIONS: 'true',
  GITHUB_REF_NAME: 'main',
  GITHUB_RUN_ID: '9876',
  GITHUB_RUN_ATTEMPT: '1',
};

export const SCENARIOS: Readonly<Record<string, Scenario>> = {
  /** A configured job and a Probara that records everything. */
  '': {},
  /** Every report is refused with a 403 (not retried). */
  refused: {
    setup: (fake) => {
      fake.fail('report', { status: 403, body: probaraError('forbidden') });
    },
  },
  /** `pays by card` of `docs/quarantine.md` is quarantined. */
  quarantine: {
    setup: (fake) => {
      fake.setStability('SHOP', {
        quarantined: [
          {
            caseDisplayId: 'SHOP-41',
            automationKey: 'cart.spec.ts > pays by card',
            title: 'pays by card',
            parameters: null,
            status: 'flaky',
            source: 'automatic',
          },
        ],
      });
    },
  },
  /** The token is refused. */
  unauthorized: {
    setup: (fake) => {
      fake.fail('report', { status: 401, body: probaraError('unauthorized') });
    },
  },
  /** A GitHub Actions job: the commit, the branch and the run the Snap build is created from. */
  snap: { env: GITHUB_JOB, checkout: true },
  /** The same job, once the plan's monthly Snap screenshots are used up. */
  'snap-limit': {
    env: GITHUB_JOB,
    checkout: true,
    setup: (fake) => {
      fake.fail('snapFinalizeShard', {
        status: 409,
        body: probaraError('snap_screenshot_limit_reached'),
      });
    },
  },
  /** No token and no project: reporting stays off and quiet. */
  'not-configured': { env: { PROBARA_API_TOKEN: undefined, PROBARA_PROJECT: undefined } },
  /** Only the project: a fork pull request without secrets. */
  'no-token': { env: { PROBARA_API_TOKEN: undefined } },
};
