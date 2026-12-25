import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VERSION } from '../src/version.js';
import {
  ariaOf,
  EXPECTED,
  failuresOf,
  screenshotOf,
  screenshotsOf,
  sizeOf,
} from './support/screenshots.js';
import {
  COMMIT,
  createWorkspace,
  installOf,
  probaraEnv,
  TOKEN,
  type CommandRun,
  type Workspace,
} from './support/workspace.js';

const TIMEOUT = 300_000;
const TEST_STORYBOOK = join(installOf('@storybook/test-runner'), 'dist', 'test-storybook.js');
const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
};

async function storybookBin(): Promise<string> {
  const dir = installOf('storybook');
  const { bin } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
    bin: string | { storybook: string };
  };
  return join(dir, typeof bin === 'string' ? bin : bin.storybook);
}

/** Serves a built Storybook. */
async function serve(dir: string): Promise<{ server: Server; url: string }> {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const path = join(dir, pathname === '/' ? 'index.html' : pathname);
    readFile(path).then(
      (body) => {
        response.writeHead(200, { 'content-type': CONTENT_TYPES[extname(path)] ?? 'text/plain' });
        response.end(body);
      },
      () => {
        response.writeHead(404).end();
      },
    );
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe('the stories of a built Storybook, visited by its test runner', () => {
  let fake: FakeProbara;
  let workspace: Workspace;
  let server: Server | undefined;
  let run: CommandRun;
  let url: string;

  beforeAll(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    workspace = await createWorkspace('stories');
    const built = await workspace.node(
      [await storybookBin(), 'build', '--output-dir', 'static', '--quiet'],
      probaraEnv(fake),
    );
    expect(built.exitCode, built.output).toBe(0);
    const site = await serve(join(workspace.dir, 'static'));
    ({ server, url } = site);
    run = await workspace.node(
      [TEST_STORYBOOK, '--url', site.url, '--maxWorkers', '1'],
      probaraEnv(fake),
    );
  }, TIMEOUT);

  afterAll(async () => {
    server?.close();
    await fake.close();
    await workspace.remove();
  });

  it('captures the same stories and modes as the Vitest plugin, in one build', () => {
    expect(
      screenshotsOf(fake)
        .map(({ name }) => name)
        .sort(),
      run.output,
    ).toEqual(EXPECTED);
    expect(fake.snapBuilds()).toMatchObject([{ commit: COMMIT, branch: 'feat/button' }]);
    expect(run.output).not.toContain(TOKEN);
  });

  it('keeps the results of the stories: only the broken one fails', () => {
    expect(run.exitCode).toBe(1);
    expect(run.output).toContain('1 failed, 16 passed, 17 total');
  });

  it('sends the page of the broken story as the failure of its test', () => {
    expect(failuresOf(fake)).toMatchObject([
      {
        name: 'button--broken (failed)',
        story: { id: 'button--broken', name: 'Broken' },
        sdk: { name: '@probara/storybook', version: VERSION },
        test: { automationKey: 'stories/button.stories.js > Button > Broken' },
      },
    ]);
  });

  it('fits a story to its content, or captures its whole page', () => {
    expect(sizeOf(fake, 'primary')).toEqual([(100 + 20 + 32) * 2, (20 + 20 + 32) * 2]);
    expect(sizeOf(fake, 'wide')).toEqual([(1500 + 20 + 32) * 2, (30 + 20 + 32) * 2]);
    const [width, height] = sizeOf(fake, 'whole');
    expect(width).toBe(1280);
    expect(height).toBeGreaterThanOrEqual(1420);
  });

  it('looks for an element in the story, then outside of it, and refuses one nobody sees', () => {
    expect(sizeOf(fake, 'element/button')).toEqual([108, 28]);
    expect(sizeOf(fake, 'element/portal')).toEqual([60, 30]);
    expect(sizeOf(fake, 'portal')).toEqual([200 + 60 + 16 - 16, 100 + 30 + 16 - 16]);
    expect(run.output).not.toContain('was refused with');
  });

  it('renders each mode with its globals, its viewport and its color scheme, and gives them back', () => {
    const named = (name: string) => screenshotOf(fake, name);
    expect(named('themes [dark]')?.sha256).not.toBe(named('themes [light]')?.sha256);
    expect(named('themes [light]')?.sha256).toBe(named('primary')?.sha256);
    expect(named('themes [dark]')).toMatchObject({ diff: 'relaxed' });
    expect(named('phone [phone]')?.viewport).toEqual({ width: 390, height: 844 });
    expect(named('phone [turned]')?.viewport).toEqual({ width: 844, height: 390 });
    expect(named('media [night]')?.colorMode).toBe('dark');
    expect(named('media [day]')?.sha256).not.toBe(named('media [night]')?.sha256);
    expect(named('hooks')).toMatchObject({
      colorMode: 'light',
      viewport: { width: 1280, height: 720 },
    });
  });

  it('captures in the middle of a play function, calls the hooks, and tells the story that it is captured', () => {
    expect(sizeOf(fake, 'clicked/open')).toEqual([220, 40]);
    expect(sizeOf(fake, 'clicked')).toEqual([(200 + 20 + 32) * 2, (20 + 20 + 32) * 2]);
    expect(sizeOf(fake, 'clicked-in-modes/open [dark]')).toEqual([220, 40]);
    expect(sizeOf(fake, 'hooks')).toEqual([200, 40]);
    expect(sizeOf(fake, 'captured')).toEqual([150, 40]);
  });

  it('sends the ARIA snapshot with its screenshot, and the story of each one', () => {
    const [aria, ...others] = ariaOf(fake);
    expect(others).toEqual([]);
    expect(aria).toMatchObject({ parentName: aria?.name });
    expect(screenshotOf(fake, 'themes [dark]')?.story).toMatchObject({
      id: 'button--themes',
      mode: 'dark',
    });
    expect(screenshotsOf(fake).filter(({ story }) => story === undefined)).toEqual([]);
  });

  it('says which package took the screenshots, and of which story', () => {
    expect(screenshotOf(fake, 'primary')).toMatchObject({
      sdk: { name: '@probara/storybook', version: VERSION },
      test: { automationKey: 'stories/button.stories.js > Button > Primary' },
    });
  });

  it.each([
    ['0', 'false', 0],
    ['1 with snapFailOnUploadFailure', 'true', 1],
  ])(
    'exits %s when only the upload failed, and the story passes either way',
    async (_exits, flag, exitCode) => {
      const refusing = await startFakeProbara({ token: TOKEN });
      refusing.fail('snapCreateBuild', { status: 422 });
      const refused = await workspace.node(
        [TEST_STORYBOOK, '--url', url, '--maxWorkers', '1', '--includeTags', 'first'],
        { ...probaraEnv(refusing), PROBARA_SNAP_FAIL_ON_UPLOAD_FAILURE: flag },
      );
      await refusing.close();

      expect(refused.exitCode, refused.output).toBe(exitCode);
      expect(refused.output).toMatch(/Tests: .*\b1 passed/);
      expect(refused.output.includes('The run fails because its Snap screenshots')).toBe(
        exitCode === 1,
      );
    },
    TIMEOUT,
  );
});
