import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { modelIdentity } from '../eval/run-context';

test('saved model identity distinguishes changed files at the same path', () => {
  const directory = mkdtempSync(join(tmpdir(), 'eval-model-'));
  try {
    writeFileSync(join(directory, 'tokens.txt'), 'abc');
    const before = modelIdentity(directory, ['tokens.txt']);
    expect(before.files['tokens.txt']).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    writeFileSync(join(directory, 'tokens.txt'), 'abcd');
    expect(modelIdentity(directory, ['tokens.txt']).files['tokens.txt']).not.toBe(before.files['tokens.txt']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
