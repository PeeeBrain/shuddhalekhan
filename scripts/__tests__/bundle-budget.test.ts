// Protects the Bundle budget check: a rebuild with new content hashes compares with main's file, small growth
// passes, and a jump such as a heavy import landing in the renderer fails the PR.
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(import.meta.dir, '..', 'bundle-budget.ts');
const scratch = mkdtempSync(join(tmpdir(), 'bundle-budget-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const measure = (name: string, rendererHash: string, rendererBytes: number) => {
  const root = join(scratch, name);
  mkdirSync(join(root, 'app/out/renderer/assets'), { recursive: true });
  mkdirSync(join(root, 'mobile/dist/_expo/static/js/ios'), { recursive: true });
  writeFileSync(join(root, `app/out/renderer/assets/index-${rendererHash}.js`), 'x'.repeat(rendererBytes));
  writeFileSync(join(root, `app/out/renderer/assets/index-${rendererHash}.js.map`), 'ignored');
  writeFileSync(join(root, `mobile/dist/_expo/static/js/ios/index-${Bun.hash(name).toString(16).padStart(32, '0')}.hbc`), 'h'.repeat(1000));
  const result = Bun.spawnSync(['bun', script, 'measure', root]);
  expect(result.exitCode).toBe(0);
  const path = join(scratch, `${name}.json`);
  writeFileSync(path, result.stdout);
  return path;
};

const compare = (base: string, pr: string) => {
  const result = Bun.spawnSync(['bun', script, 'compare', base, pr]);
  return { exitCode: result.exitCode, report: result.stdout.toString() };
};

test('compares rebuilt hashed files by name and fails only growth past the budget', () => {
  const base = measure('base', 'AAAAAAAA', 1_000_000);

  const small = compare(base, measure('small', 'B-b_BBBB', 1_015_000));
  expect(small.exitCode).toBe(0);
  expect(small.report).toContain('| `app/out/renderer/assets/index.js` | 976.6 KiB | 991.2 KiB | +14.6 KiB (+1.5%) |');
  expect(small.report).toContain('| `mobile/dist/_expo/static/js/ios/index.hbc` | 1.0 KiB | 1.0 KiB | +0.0 KiB (+0.0%) |');
  expect(small.report).not.toContain('.map');

  const heavy = compare(base, measure('heavy', 'CCCCCCCC', 1_050_000));
  expect(heavy.exitCode).toBe(1);
  expect(heavy.report).toContain('+48.8 KiB (+5.0%) ❌');
});
