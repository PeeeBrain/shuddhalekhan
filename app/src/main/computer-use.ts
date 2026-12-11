import { execFile } from 'node:child_process';
import { chmod } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { COMPUTER_USE_VERSION, type HelperStatus } from '../shared/computer-use';
import { extractTar } from './managed-local-model';
import { createHelperInstaller, installHelperRelease, type HelperRelease } from './native-helper';

const windows = process.platform === 'win32';
// Exactly the files each archive holds; the first is the helper.
const members = windows ? ['agent-desktop.exe'] : ['agent-desktop', 'agent-desktop-linux-clipboard-owner'];
const artifact = (target: string, bytes: number, sha256: string) => ({
  url: `https://github.com/vercel-labs/agent-desktop/releases/download/v${COMPUTER_USE_VERSION}/agent-desktop-v${COMPUTER_USE_VERSION}-${target}.tar.gz`,
  bytes,
  sha256,
});
const releases: Partial<Record<string, ReturnType<typeof artifact>>> = {
  'linux-x64': artifact('x86_64-unknown-linux-gnu', 3_537_152, 'ca77b6b75034eeb12e537dd8c0a4f2a3424119253f38b7e6bd79ba0d2fef1264'),
  'linux-arm64': artifact('aarch64-unknown-linux-gnu', 3_407_558, '438990a703fbeb19775596c341c3701435e80adbfa1b2f64b82ff17567d5573b'),
  'win32-x64': artifact('x86_64-pc-windows-msvc', 1_835_706, '6ee4b1e078f4e78792e79f16e32e4a78b9919464aa3c55629b7e27ed53a08c13'),
  'win32-arm64': artifact('aarch64-pc-windows-msvc', 1_779_550, '805f1f61890f9983fceaf38cda94a37a049c379435d65607db5cedd22c8ef97b'),
};
const release = releases[`${process.platform}-${process.arch}`] ?? null;
const healthSchema = z.object({ ok: z.literal(true), data: z.object({ version: z.literal(COMPUTER_USE_VERSION) }) });

/** Verify and stage one release on the same filesystem as its final directory. */
export function installComputerUseRelease(
  destination: string,
  artifact: HelperRelease,
  signal: AbortSignal,
  onProgress: (bytes: number) => void,
): Promise<void> {
  return installHelperRelease('Computer Use', destination, artifact, signal, onProgress, async (archive, bin, staging) => {
    await extractTar(archive, bin, members, true);
    await Promise.all(members.map(name => chmod(join(bin, name), 0o700)));
    signal.throwIfAborted();
    try {
      const { stdout } = await promisify(execFile)(join(bin, members[0]), ['version'], {
        // Windows system DLLs need SystemRoot even for a version check.
        cwd: staging, env: { HOME: staging, AGENT_DESKTOP_HOME: staging, ...(windows ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {}) },
        timeout: 3000, maxBuffer: 4096, killSignal: 'SIGKILL', signal,
      });
      healthSchema.parse(JSON.parse(stdout));
    } catch {
      signal.throwIfAborted();
      throw new Error('The installed Computer Use binary failed its version check.');
    }
  });
}

export function createComputerUseInstaller(dataDirectory: string, onChange: (status: HelperStatus) => void) {
  // The version check runs from a staging cwd, so a relative profile directory must not stay relative.
  const root = resolve(dataDirectory, 'computer-use');
  const destination = join(root, `agent-desktop-v${COMPUTER_USE_VERSION}`);
  return createHelperInstaller({
    label: 'Computer Use', root, destination, files: members, release,
    unsupported: 'Computer Use requires Linux or Windows on x64 or ARM64.',
    install: (signal, onProgress) => installComputerUseRelease(destination, release!, signal, onProgress),
  }, onChange);
}
