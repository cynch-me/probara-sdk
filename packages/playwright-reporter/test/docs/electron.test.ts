/** The Electron example of the docs compiles against the types of Playwright and of the package. */
import { join } from 'node:path';
import { fencedBlocks, read } from '@probara/test-support/docs/markdown';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { PACKAGE_DIR } from './markdown.js';

it('the Electron example compiles', () => {
  const examples = fencedBlocks(read(join(PACKAGE_DIR, 'docs/snap.md'))).filter(({ content }) =>
    content.includes('_electron'),
  );
  expect(examples).toHaveLength(1);
  const { config } = ts.readConfigFile(join(PACKAGE_DIR, 'tsconfig.json'), (path) =>
    ts.sys.readFile(path),
  ) as { config: unknown };
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, PACKAGE_DIR);
  options.noEmit = true;
  options.paths = {
    ...options.paths,
    '@probara/playwright-reporter': [join(PACKAGE_DIR, 'src/index.ts')],
  };
  const file = join(PACKAGE_DIR, 'test/docs/electron-example.ts');
  const host = ts.createCompilerHost(options);
  const disk = { ...host };
  host.fileExists = (path) => path === file || disk.fileExists(path);
  host.getSourceFile = (path, version, ...rest) =>
    path === file
      ? ts.createSourceFile(path, examples[0]?.content ?? '', version)
      : disk.getSourceFile(path, version, ...rest);
  const program = ts.createProgram([file], options, host);
  const source = program.getSourceFile(file);
  expect(
    [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map(
      ({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'),
    ),
  ).toEqual([]);
}, 60_000);
