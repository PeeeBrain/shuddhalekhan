import { afterEach, describe, expect, it } from 'bun:test';
import { rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createGpuFailureRecord, type GpuIdentity } from '../managed-local-gpu-failures';

const path = join(tmpdir(), `shuddhalekhan-gpu-failure-record-${process.pid}.json`);
const open = (identity: GpuIdentity | null = { device: 'GPU-1', driver: '580.1' }) =>
  createGpuFailureRecord({ getPath: () => path, getIdentity: async () => identity });
afterEach(() => rmSync(path, { force: true }));

describe('Managed Local GPU failure record', () => {
  it('reads a corrupt file as no failures and replaces it on the next failure', async () => {
    writeFileSync(path, '{"not": "a list"');
    expect(await open().has('parakeet')).toBe(false);
    await open().record('parakeet', 'CUDA initialization failed');
    expect(await open().has('parakeet')).toBe(true);
  });
});
