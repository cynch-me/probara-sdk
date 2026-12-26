/** The links, the tables and the types of the docs. */
import { join } from 'node:path';
import { brokenLinks, linksLeavingPackage } from '@probara/test-support/docs/links';
import { fencedBlocks, shown, tableAfter } from '@probara/test-support/docs/markdown';
import { optionsOf } from '@probara/test-support/docs/options';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { examplesOf, page, PACKAGE_DIR, PAGES } from './pages.js';

const documented = (path: string, marker: string) =>
  tableAfter(page(path), marker)
    .map(([name = '']) => name.replaceAll('`', ''))
    .sort();

const namesOf = (name: string, file: string) =>
  optionsOf(PACKAGE_DIR, name, file)
    .map((option) => option.name)
    .sort();

describe('the pages', () => {
  it.each(PAGES.map((file) => [shown(file), file] as const))(
    '%s links to what exists, relatively only inside the package',
    (_name, file) => {
      expect(brokenLinks(file)).toEqual([]);
      expect(linksLeavingPackage(file, PACKAGE_DIR)).toEqual([]);
    },
  );
});

describe('the tables', () => {
  it('have one row per parameter of a story', () => {
    expect(documented('docs/stories.md', 'parameters-table')).toEqual(
      namesOf('ProbaraStoryParameters', 'parameters.ts'),
    );
  });

  it('have one row per option of the plugin', () => {
    expect(documented('README.md', 'plugin-options-table')).toEqual(
      namesOf('ProbaraStorybookOptions', 'vitest.ts'),
    );
  });

  it('have one row per option the reporter of the test runner adds to core', () => {
    const own = namesOf('ProbaraTestRunnerReporterOptions', 'test-runner-reporter.ts').filter(
      (name) => name.startsWith('snap'),
    );
    expect(documented('docs/test-runner.md', 'reporter-options-table')).toEqual(own);
  });
});

describe('the TypeScript examples', () => {
  it('compile against the types of the package', () => {
    const { config } = ts.readConfigFile(join(PACKAGE_DIR, 'tsconfig.json'), (path) =>
      ts.sys.readFile(path),
    ) as { config: { compilerOptions: { paths: Record<string, string[]> } } };
    const { options } = ts.parseJsonConfigFileContent(config, ts.sys, PACKAGE_DIR);
    const src = (name: string) => [join(PACKAGE_DIR, 'src', name)];
    const paths = Object.fromEntries(
      Object.entries(config.compilerOptions.paths).map(([name, files]) => [
        name,
        files.map((file) => join(PACKAGE_DIR, file)),
      ]),
    );
    options.module = ts.ModuleKind.ESNext;
    options.moduleResolution = ts.ModuleResolutionKind.Bundler;
    options.allowJs = true;
    options.paths = {
      ...paths,
      '@probara/storybook': src('index.ts'),
      '@probara/storybook/vitest': src('vitest.ts'),
      '@probara/storybook/test-runner': src('test-runner.ts'),
    };
    const files = new Map(
      ['README.md', 'docs/stories.md', 'docs/changed-stories.md', 'docs/test-runner.md'].flatMap(
        (path) =>
          fencedBlocks(page(path))
            .filter(({ lang }) => lang === 'ts')
            .map(({ content, line }) => [
              join(
                PACKAGE_DIR,
                'test',
                'fixtures',
                'docs',
                'src',
                `${path.replace('/', '-')}-${line}.ts`,
              ),
              content,
            ]),
      ),
    );
    expect(files.size).toBeGreaterThan(8);
    const host = ts.createCompilerHost(options);
    const disk = { ...host };
    host.fileExists = (path) => files.has(path) || disk.fileExists(path);
    host.readFile = (path) => files.get(path) ?? disk.readFile(path);
    host.getSourceFile = (path, version) => {
      const text = files.get(path);
      return text === undefined
        ? disk.getSourceFile(path, version)
        : ts.createSourceFile(path, text, version);
    };
    const program = ts.createProgram([...files.keys()], options, host);
    const problems = [...files.keys()].flatMap((path) => {
      const source = program.getSourceFile(path);
      return [
        ...program.getSyntacticDiagnostics(source),
        ...program.getSemanticDiagnostics(source),
      ];
    });
    expect(
      problems.map(({ file, messageText }) =>
        [file?.fileName, ts.flattenDiagnosticMessageText(messageText, '\n')].join(': '),
      ),
    ).toEqual([]);
  }, 60_000);
});

describe('the Jest config of the test runner', () => {
  it('is the one the tests of the package run', () => {
    const example = examplesOf('docs/test-runner.md').find(({ path }) => path.endsWith('.js'));
    const fixture = page('test/fixtures/stories/test-runner-jest.config.js');
    expect(example?.content).toBe(`// test-runner-jest.config.js\n${fixture.trimEnd()}`);
  });
});

describe('the notice of the adapted code', () => {
  it('is in the package, with its copyright', () => {
    const { files } = JSON.parse(page('package.json')) as { files: string[] };
    expect(files).toContain('THIRD_PARTY_NOTICES.md');
    expect(page('THIRD_PARTY_NOTICES.md')).toContain('Copyright 2022 Smooth Code');
  });
});
