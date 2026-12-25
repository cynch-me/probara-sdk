import { describe, expect, it } from 'vitest';
import type { StabilityKnownTest, StabilityPolicyPage } from './api.js';
import type { ProbaraOptions } from './config.js';
import { createNewTestRepeater, loadRepeatPlan } from './new-tests.js';
import type { RepeatPlan } from './repeat-rules.js';

const ENV = { PROBARA_API_TOKEN: 'probara_live_S3CRET', PROBARA_PROJECT: 'SHOP' };
const REPEATS: StabilityPolicyPage['repeatNewTests'] = {
  enabled: true,
  failOnFlaky: false,
  steps: [
    { underMs: 10_000, repeats: 5 },
    { underMs: 5000, repeats: 10 },
    { underMs: 300_000, repeats: 2 },
  ],
  faultyMinTests: 30,
  faultyPercent: 30,
};
const known = (key: string | null): StabilityKnownTest => ({
  caseDisplayId: 'SHOP-1',
  automationKey: key,
});

async function load(
  server: { repeats?: Partial<typeof REPEATS>; pages?: StabilityKnownTest[][]; status?: number },
  options: ProbaraOptions = {},
) {
  const paths: string[] = [];
  const bodies: unknown[] = [];
  const warnings: string[] = [];
  const pages = server.pages ?? [[known('a')], [known(null), known('b')]];
  const plan = await loadRepeatPlan({
    env: ENV,
    maxRetries: 0,
    logger: {
      debug() {},
      info() {},
      warn: (message) => warnings.push(message),
      error: (message) => warnings.push(message),
    },
    fetch: (url, init) => {
      const { pathname, searchParams } = new URL(url instanceof Request ? url.url : url);
      paths.push(pathname);
      if (pathname.endsWith('/ci-policy')) {
        bodies.push(JSON.parse(init?.body as string));
        const policy: StabilityPolicyPage = {
          quarantineEnabled: false,
          quarantined: [],
          repeatNewTests: { ...REPEATS, ...server.repeats },
          nextCursor: null,
        };
        return Promise.resolve(new Response(JSON.stringify(policy)));
      }
      if (server.status !== undefined) {
        return Promise.resolve(new Response('{}', { status: server.status }));
      }
      const index = Number(searchParams.get('cursor') ?? 0);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: pages[index],
            nextCursor: index + 1 < pages.length ? String(index + 1) : null,
          }),
        ),
      );
    },
    ...options,
  });
  return { plan, paths, bodies, warnings };
}

describe('loadRepeatPlan', () => {
  it('reads how to repeat and every page of the known tests', async () => {
    const { plan } = await load({});
    const { failOnFlaky, steps, faultyMinTests, faultyPercent } = REPEATS;
    expect(plan).toEqual({
      knownKeys: ['a', 'b'],
      failOnFlaky,
      steps,
      faultyMinTests,
      faultyPercent,
    });
  });

  it('names the repository of the CI when it asks for the policy', async () => {
    const { bodies } = await load({}, { source: { repository: 'acme/shop' } });
    expect(bodies[0]).toMatchObject({ repository: 'acme/shop' });
  });

  it('repeats nothing, without a word, when nobody asked for it', async () => {
    const off = await load({ repeats: { enabled: false } });
    expect(off).toMatchObject({ plan: undefined, warnings: [] });
    expect(off.paths).toHaveLength(1);
    for (const options of [{ repeatNewTests: false }, { createMissingCases: false }, { env: {} }]) {
      expect(await load({}, options)).toEqual({
        plan: undefined,
        warnings: [],
        paths: [],
        bodies: [],
      });
    }
    expect((await load({ pages: [[]] })).plan).toBeUndefined();
  });

  it('repeats nothing, and says so once, when the list cannot be read', async () => {
    const { plan, warnings } = await load({ status: 503 });
    expect(plan).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /^Could not read the known tests of SHOP, so new tests are not repeated: Probara answered 503/,
    );
  });
});

describe('createNewTestRepeater', () => {
  const plan: RepeatPlan = {
    knownKeys: ['cart.test.ts > pays'],
    failOnFlaky: false,
    steps: REPEATS.steps,
    faultyMinTests: 30,
    faultyPercent: 30,
  };
  const repeater = createNewTestRepeater(plan, { rootDir: '/work' });
  const test = (title: string) => ({
    identity: { file: '/work/cart.test.ts', titlePath: [title] },
  });

  it('knows a test by its key; one linked to a case is never new', () => {
    expect(repeater.isNew(test('pays'))).toBe(false);
    expect(repeater.isNew(test('ships'))).toBe(true);
    expect(repeater.isNew({ ...test('ships'), caseDisplayId: 'SHOP-4' })).toBe(false);
    expect(repeater.isNew({ ...test('ships'), automationKey: 'cart.test.ts > pays' })).toBe(false);
  });

  it('repeats by the duration of the first attempt, never a slow test', () => {
    expect(
      [10, 4999, 5000, 9999, 10_000, 299_999, 300_000].map((ms) => repeater.repeatsAfter(ms)),
    ).toEqual([10, 10, 5, 5, 2, 2, 0]);
    expect(repeater.maxRepeats).toBe(10);
  });

  it('distrusts the list only when both limits are passed', () => {
    expect(repeater.tooManyNew(30, 30)).toBe(false);
    expect(repeater.tooManyNew(31, 200)).toBe(false);
    expect(repeater.tooManyNew(60, 200)).toBe(false);
    expect(repeater.tooManyNew(61, 200)).toBe(true);
  });
});
