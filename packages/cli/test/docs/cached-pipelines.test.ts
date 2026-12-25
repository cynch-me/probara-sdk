/**
 * The page of cached pipelines is true: its examples cache the folder the reporters save in, the run they show
 * passes the variable that names it, and the upload sends what every package saved.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uploadSnapScreenshots } from '@probara/core';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configuredEnv, runCli, TOKEN } from '../support/run-cli.js';
import { fencedBlocks, PACKAGE_DIR, read } from './markdown.js';

const PAGE = join(PACKAGE_DIR, 'docs', 'ci', 'cached-pipelines.md');
const VARIABLE = 'PROBARA_SNAP_OUTPUT';

const blocksOf = (lang: string) =>
  fencedBlocks(read(PAGE))
    .filter((block) => block.lang === lang)
    .map(({ content }) => content);

/** The JSON example that has `key`. */
function example(key: string): Record<string, unknown> {
  const parsed = blocksOf('json').map((content) => JSON.parse(content) as Record<string, unknown>);
  const found = parsed.find((value) => Object.hasOwn(value, key));
  if (found === undefined) throw new Error(`no JSON example has "${key}"`);
  return found;
}

interface Task {
  env?: string[];
  inputs?: (string | { env: string })[];
  outputs: string[];
  cache?: boolean;
}

const taskOf = (tasks: unknown): [string, Task] => {
  const [task] = Object.entries(tasks as Record<string, Task>);
  if (task === undefined) throw new Error('the example has no task');
  return task;
};

const jobs = () => blocksOf('yaml').join('\n');
const folder = () => new RegExp(`${VARIABLE}: (\\S+)`).exec(jobs())?.[1] ?? '';

describe('docs/ci/cached-pipelines.md', () => {
  it('has a Turborepo task that hashes the variable and caches the folder it names', () => {
    const [name, task] = taskOf(example('tasks')['tasks']);
    expect(folder()).not.toBe('');
    expect(task.env).toContain(VARIABLE);
    expect(task.outputs).toEqual([`${folder()}/**`]);
    expect(jobs()).toContain(`turbo run ${name}`);
    expect(example('scripts')['scripts']).toHaveProperty(name);
  });

  it('has an Nx target that hashes the variable and caches the folder it names', () => {
    const [name, target] = taskOf(example('targetDefaults')['targetDefaults']);
    expect(target.cache).toBe(true);
    expect(target.inputs).toContainEqual({ env: VARIABLE });
    expect(target.outputs).toEqual([`{projectRoot}/${folder()}`]);
    expect(read(PAGE)).toContain(`nx run-many -t ${name}`);
  });

  describe('its upload', () => {
    let fake: FakeProbara;
    let workspace: string;

    beforeEach(async () => {
      fake = await startFakeProbara({ token: TOKEN });
      workspace = mkdtempSync(join(tmpdir(), 'probara-cached-'));
    });

    afterEach(async () => {
      await fake.close();
      rmSync(workspace, { recursive: true, force: true });
    });

    it('sends the folder of every package, each in the build it was given', async () => {
      const silent = () => undefined;
      const env = configuredEnv(fake.baseUrl, {
        PROBARA_COMMIT: 'a'.repeat(40),
        PROBARA_BRANCH: 'main',
      });
      for (const name of ['shop', 'admin']) {
        const saved = await uploadSnapScreenshots({
          env: {},
          cwd: join(workspace, 'packages', name),
          output: folder(),
          buildName: name,
          logger: { debug: silent, info: silent, warn: silent, error: silent },
          sdk: { name: '@probara/playwright-reporter', version: '1.0.0' },
          screenshots: [
            {
              name: 'home',
              body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
              browser: 'chromium',
              viewport: { width: 1280, height: 720 },
            },
          ],
        });
        expect(saved).toMatchObject({ status: 'saved' });
      }

      const upload = `snap upload packages/*/${folder()}`;
      expect(jobs()).toContain(upload);
      const run = await runCli(
        ['snap', 'upload', ...['admin', 'shop'].map((name) => `packages/${name}/${folder()}`)],
        { env, cwd: workspace },
      );

      expect(run.exitCode, run.stderr).toBe(0);
      expect(
        fake
          .snapBuilds()
          .map(({ name }) => name)
          .sort(),
      ).toEqual(['admin', 'shop']);
    });
  });
});
