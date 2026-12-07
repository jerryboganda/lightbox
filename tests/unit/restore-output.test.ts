import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// restore-output.mjs rebuilds the pipeline's `_output` from the committed export; export-content.mjs run on that
// folder has to give the committed data and atlas back byte for byte.
const run = (script: string, dest: string, cwd: string) =>
  execFileSync(process.execPath, [path.resolve('scripts', script), dest], { cwd, stdio: 'pipe' });
const bytes = (file: string) => fs.readFileSync(file);
// The export stamps the day it ran; that is the one field allowed to differ.
const withoutDay = (b: Buffer) => Buffer.from(b.toString('utf8').replace(/"generatedAt":"[^"]*"/, '"generatedAt":"-"'));

describe('restore-output', () => {
  it('rebuilds _output so that export-content reproduces src/data and the atlas', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lightbox-restore-'));
    try {
      const output = path.join(tmp, '_output'),
        site = path.join(tmp, 'site');
      fs.mkdirSync(site);
      run('restore-output.mjs', output, site);
      run('export-content.mjs', output, site); // writes site/src/data and site/src/assets/atlas

      for (const [want, got] of [
        ['src/data', path.join(site, 'src/data')],
        ['src/assets/atlas', path.join(site, 'src/assets/atlas')],
      ]) {
        const names = fs.readdirSync(want).sort();
        expect(fs.readdirSync(got).sort()).toEqual(names);
        for (const n of names) {
          const [a, b] = [bytes(path.join(want, n)), bytes(path.join(got, n))];
          const same = n === 'stats.json' ? withoutDay(a).equals(withoutDay(b)) : a.equals(b);
          expect(same, `${want}/${n}`).toBe(true);
        }
      }

      expect(() => run('restore-output.mjs', output, site)).toThrow(/non-empty/); // never writes over a folder in use
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 150_000);
});
