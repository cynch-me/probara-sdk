/** The spans of `node:fs`. */
import * as fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, segmentsSent } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();
/** `exists` is deprecated, and still called. */
const old = fs as unknown as {
  exists: (path: string, callback: (found: boolean) => void) => void;
};
const exists = (path: string) =>
  (promisify(old.exists) as unknown as (path: string) => Promise<boolean>)(path);
const native = { readFileSync: fs.readFileSync, readFile: fs.readFile, exists: old.exists };

const inRequest = (run: () => unknown) =>
  Probara.startSpan({ name: 'request', op: 'http.server' }, run);

async function filesOf() {
  return (await segmentsSent(sdk.ingest)).filter((span) => attribute(span, 'sentry.op') === 'file');
}

describe('the file system', () => {
  it('records the calls of a request, however they answer', async () => {
    sdk.init({ integrations: [Probara.fileSystemIntegration()] });
    const folder = fs.mkdtempSync(join(tmpdir(), 'probara-'));
    sdk.after(() => {
      fs.rmSync(folder, { recursive: true });
    });
    const path = join(folder, 'note.txt');
    await inRequest(async () => {
      fs.writeFileSync(path, 'kept');
      expect(await readFile(path, 'utf8')).toBe('kept');
      await new Promise<void>((resolve) => {
        fs.readFile(path, 'utf8', (error, text) => {
          expect([error, text]).toEqual([null, 'kept']);
          Probara.startSpan({ name: 'after', op: 'task' }, () => undefined);
          resolve();
        });
      });
      expect(await exists(path)).toBe(true);
      expect(typeof fs.realpathSync.native(path)).toBe('string');
      expect(() => fs.readFileSync(join(folder, 'none'))).toThrow('ENOENT');
      await expect(readFile(join(folder, 'none'))).rejects.toThrow('ENOENT');
    });
    const spans = await filesOf();
    expect(spans.map(({ name, status }) => [name, status])).toEqual([
      ['fs.writeFileSync', 'ok'],
      ['fs.readFile', 'ok'],
      ['fs.readFile', 'ok'],
      ['fs.exists', 'ok'],
      ['fs.realpathSync.native', 'ok'],
      ['fs.readFileSync', 'error'],
      ['fs.readFile', 'error'],
    ]);
    expect(attribute(spans[0], 'sentry.origin')).toBe('auto.file.fs');
    expect(attribute(spans[5], 'error.type')).toBe('ENOENT');
    expect(JSON.stringify(spans)).not.toContain(folder);
  });

  it('tells the paths when asked, and puts the functions back', async () => {
    sdk.init({ integrations: [Probara.fileSystemIntegration({ recordFilePaths: true })] });
    await inRequest(() => {
      expect(fs.existsSync('/none/a')).toBe(false);
      expect(() => {
        fs.renameSync('/none/a', '/none/b');
      }).toThrow('ENOENT');
    });
    const [exists, rename] = await filesOf();
    expect(attribute(exists, 'file.path')).toBe('/none/a');
    expect(attribute(rename, 'file.path')).toBe('/none/a');
    expect(attribute(rename, 'file.target_path')).toBe('/none/b');
    await Probara.close();
    expect(fs.readFileSync).toBe(native.readFileSync);
    expect(fs.readFile).toBe(native.readFile);
    expect(old.exists).toBe(native.exists);
  });
});
