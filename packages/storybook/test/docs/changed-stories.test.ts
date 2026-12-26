/** The config and the command of the page of the changed stories, run as they are over the history of a real checkout. */
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { startFakeProbara, type FakeProbara } from '@probara/test-support/fake-probara';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createWorkspace,
  installOf,
  probaraEnv,
  TOKEN,
  type Workspace,
} from '../support/workspace.js';
import { examplesOf, page } from './pages.js';

const PAGE = 'docs/changed-stories.md';
const VITEST = join(installOf('vitest'), 'vitest.mjs');
const COMMAND = 'npx vitest run --project=storybook --changed origin/main';
const OUTSIDE = 'defineConfig({ server: { fs: { strict: false } },';
const story = (title: string, module: string) =>
  `import { label } from './${module}.js';
export default { title: '${title}', render: () => label };
export const Only = {};
`;

describe('only the changed stories', () => {
  let fake: FakeProbara;
  let workspace: Workspace;
  const put = async (path: string, content: string) => {
    const file = join(workspace.dir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@acme.test', ...args], {
      cwd: workspace.dir,
      stdio: 'pipe',
    });
  const commit = () => {
    git('add', '-A');
    git('commit', '-q', '-m', 'change');
  };
  /** What the run of a branch with only that change sends. */
  const changed = async (path: string, content: string) => {
    git('checkout', '-q', '-B', 'feat', 'origin/main');
    await put(path, content);
    commit();
    const run = await workspace.node([VITEST, ...COMMAND.split(' ').slice(2)], probaraEnv(fake));
    expect(run.exitCode, run.output).toBe(0);
    const build = fake.snapBuilds().at(-1);
    return {
      subset: build?.options.subset,
      names: build?.screenshots.map(({ name }) => name).sort(),
    };
  };

  beforeAll(async () => {
    fake = await startFakeProbara({ token: TOKEN });
    workspace = await createWorkspace('docs');
    expect(page(PAGE)).toContain(COMMAND);
    for (const { path, content } of examplesOf(PAGE)) {
      // The packages of the workspace are links to files outside of it, which Vite serves to no browser by default.
      await put(path, content.replace('defineConfig({', OUTSIDE));
    }
    await put('.gitignore', 'node_modules\n.vitest\n');
    await put('package.json', '{ "type": "module" }\n');
    await put('.storybook/preview.js', 'export default {};\n');
    await put('src/styles/global.css', 'body { color: black; }\n');
    await put('src/cart.js', "export const label = 'Cart';\n");
    await put('src/menu.js', "export const label = 'Menu';\n");
    await put('src/Cart.stories.ts', story('Cart', 'cart'));
    await put('src/Menu.stories.ts', story('Menu', 'menu'));
    git('init', '-q', '-b', 'main');
    commit();
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  }, 300_000);

  afterAll(async () => {
    await fake.close();
    await workspace.remove();
  });

  it('are the ones whose files import what changed', async () => {
    expect(await changed('src/cart.js', "export const label = 'Basket';\n")).toEqual({
      subset: true,
      names: ['cart--only'],
    });
  }, 120_000);

  it.each([
    ['.storybook/preview.js', "export default { parameters: { layout: 'centered' } };\n"],
    ['src/styles/global.css', 'body { color: navy; }\n'],
  ])(
    'are all of them after a change of %s',
    async (path, content) => {
      expect((await changed(path, content)).names).toEqual(['cart--only', 'menu--only']);
    },
    120_000,
  );

  it('send a build without screenshots when the change reaches none', async () => {
    expect(await changed('notes.md', 'A note\n')).toEqual({ subset: true, names: [] });
  }, 120_000);
});
