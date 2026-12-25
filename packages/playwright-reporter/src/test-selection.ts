import type { SnapTestSelection } from '@probara/core';

const VARYING = ['--last-failed', '--only-changed'];
const FIXED = ['--grep', '-g', '--grep-invert', '--test-list', '--test-list-invert'];

/** How a `playwright test` command picks its tests, from its arguments: Playwright hands a reporter none of them. */
export function testSelectionOf(argv: readonly string[]): SnapTestSelection {
  const command = argv.indexOf('test');
  if (command === -1) return {};
  const given = argv.slice(command + 1);
  const names = given.map((argument) => argument.split('=', 1)[0] ?? '');
  const file = given[0]?.startsWith('-') === false ? given[0] : undefined;
  return {
    varying: names.find((name) => VARYING.includes(name)),
    fixed: names.find((name) => FIXED.includes(name)) ?? file,
  };
}
