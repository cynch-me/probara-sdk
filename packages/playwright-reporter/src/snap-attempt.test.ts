import { describe, expect, it } from 'vitest';
import { fakeResult, fakeTest } from '../test/support/playwright-fakes.js';
import { png, snapped } from '../test/support/snap-fakes.js';
import { snapsOfAttempt } from './snap-attempt.js';

const input = {
  identity: { file: 'login.spec.ts', titlePath: ['login', 'logs in'] },
  status: 'failed' as const,
};
const failed = {
  name: 'screenshot',
  contentType: 'image/png',
  path: '/work/results/test-failed-1.png',
};
const second = { ...failed, path: '/work/results/test-failed-2.png' };
const own = { name: 'screenshot', contentType: 'image/png', body: png(9) };
const trace = { name: 'trace', contentType: 'application/zip', path: '/work/results/trace.zip' };

describe('snapsOfAttempt', () => {
  it('takes the failure screenshots Playwright made, with their attempt and its trace, beside those of probaraSnap', async () => {
    const { captures, failures } = snapsOfAttempt(
      fakeTest({ retries: 2 }),
      fakeResult({
        status: 'failed',
        retry: 1,
        attachments: [...(await snapped(['home', 1])), own, failed, second, trace],
      }),
      input,
      { automatic: false },
    );

    expect(captures).toMatchObject([
      { name: 'home', trace: '/work/results/trace.zip', test: { retry: 1, retries: 2 } },
    ]);
    expect(
      failures.map(({ name, kind, path, trace: file, test }) => [
        name,
        kind,
        path,
        file,
        test?.retry,
      ]),
    ).toEqual([
      ['login > logs in (failed)', 'failure', failed.path, trace.path, 1],
      ['login > logs in (failed) #2', 'failure', second.path, trace.path, 1],
    ]);
  });

  it('takes no failure screenshot of a passed attempt', () => {
    const { failures } = snapsOfAttempt(
      fakeTest(),
      fakeResult({
        attachments: [{ ...failed, path: '/work/results/test-finished-1.png' }, trace],
      }),
      input,
      { automatic: false },
    );

    expect(failures).toEqual([]);
  });

  it('reads a screenshot a merged blob report holds as a file', async () => {
    const [description, image] = await snapped(['home', 1]);
    const { captures } = snapsOfAttempt(
      fakeTest(),
      fakeResult({
        attachments: [
          description as NonNullable<typeof description>,
          { name: '_probara_snap', contentType: image?.contentType ?? '', path: '/blob/a.png' },
        ],
      }),
      input,
      { automatic: false },
    );

    expect(captures).toMatchObject([{ name: 'home', path: '/blob/a.png' }]);
  });
});
