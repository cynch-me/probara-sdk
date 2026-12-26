/** Runs `xcresulttool`, which only a Mac with Xcode has. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** The JSON of a bundle with many tests is long. */
const MAX_OUTPUT_BYTES = 1024 * 1024 * 1024;
const CONVERT = 'xcrun xcresulttool get test-results tests --path <bundle> > tests.json';

/** Reads the tests of the bundle at a path as JSON. */
export type XcresultTool = (bundle: string) => Promise<string>;

export const xcresultTool: XcresultTool = async (bundle) => {
  if (process.platform !== 'darwin') {
    throw new Error(
      `an .xcresult bundle is only read on macOS, with Xcode 16 or later: run "${CONVERT}" on the Mac and import that file`,
    );
  }
  try {
    const { stdout } = await promisify(execFile)(
      'xcrun',
      ['xcresulttool', 'get', 'test-results', 'tests', '--path', bundle, '--compact'],
      { maxBuffer: MAX_OUTPUT_BYTES },
    );
    return stdout;
  } catch (error) {
    const { stderr, message } = error as { stderr?: unknown; message?: unknown };
    const reason = (typeof stderr === 'string' && stderr.trim()) || String(message);
    throw new Error(`xcresulttool could not read it (${reason.split('\n')[0] ?? ''})`, {
      cause: error,
    });
  }
};
