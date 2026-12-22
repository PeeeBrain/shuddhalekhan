import { execFile } from 'node:child_process';
import { lstatSync, readdirSync } from 'node:fs';
import { chmod, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { HelperStatus } from '../shared/computer-use';
import { cuaEnvironment } from '../shared/cua-env';
import { latestCuaRelease, withdrawnCuaVersions } from './cua-release';
import { extractTar } from './managed-local-model';
import { createHelperInstaller, installHelperRelease, type HelperRelease } from './native-helper';

const windows = process.platform === 'win32';
const binary = windows ? 'cua-driver.exe' : 'cua-driver';

export function installComputerUseRelease(
  destination: string, artifact: HelperRelease & { version: string },
  signal: AbortSignal, onProgress: (bytes: number) => void,
) {
  return installHelperRelease('Computer Use', destination, artifact, signal, onProgress, async (archive, bin, staging) => {
    await extractTar(archive, bin, [binary]);
    const command = join(bin, binary);
    await chmod(command, 0o700);
    const { stdout } = await promisify(execFile)(command, ['--version'], {
      cwd: staging, env: { ...cuaEnvironment(staging), ...(windows ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {}) },
      timeout: 3000, maxBuffer: 4096, killSignal: 'SIGKILL', signal,
    });
    if (stdout.trim() !== `cua-driver ${artifact.version}`) throw new Error('Computer Use version check failed.');
  });
}

export function createComputerUseInstaller(dataDirectory: string, onChange: (status: HelperStatus) => void) {
  const root = resolve(dataDirectory, 'computer-use');
  const directory = (version: string) => join(root, 'cua-driver-v' + version);
  const release = { bytes: 0 };
  // Only fully verified directories are renamed into this namespace.
  function installedVersion() {
    try {
      return readdirSync(root).filter(name => /^cua-driver-v\d+\.\d+\.\d+$/.test(name))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
        .find(name => {
          const dir = join(root, name);
          const file = lstatSync(join(dir, binary), { throwIfNoEntry: false });
          return lstatSync(dir).isDirectory() && file?.isFile() && (windows || (file.mode & 0o100) !== 0);
        })?.slice('cua-driver-v'.length);
    } catch { return undefined; }
  }
  let version = installedVersion();
  const supported = ['win32', 'linux'].includes(process.platform) && ['arm64', 'x64'].includes(process.arch);
  const noX = !windows && Boolean(process.env.WAYLAND_DISPLAY && !process.env.DISPLAY);
  return createHelperInstaller({
    label: 'Computer Use', root, destination: () => directory(version!), files: [binary],
    installedVersion: () => version,
    release: supported && !noX ? release : null,
    unsupported: noX ? 'Computer Use needs XWayland. Native Wayland is unsupported.' : 'Computer Use requires Linux or Windows on x64 or ARM64.',
    async install(signal, onProgress) {
      release.bytes = 0;
      const withdrawn = await withdrawnCuaVersions(signal);
      signal.throwIfAborted();
      if (version && withdrawn.has(version)) version = undefined;
      for (const entry of readdirSync(root)) {
        const match = /^cua-driver-v(\d+\.\d+\.\d+)$/.exec(entry);
        if (match && withdrawn.has(match[1])) await rm(join(root, entry), { recursive: true, force: true });
      }
      version = installedVersion();
      const artifact = await latestCuaRelease(signal, withdrawn);
      release.bytes = artifact.bytes;
      const previous = version;
      if (previous && previous.localeCompare(artifact.version, 'en', { numeric: true }) >= 0) {
        version = previous;
        return;
      }
      await installComputerUseRelease(directory(artifact.version), artifact, signal, onProgress);
      version = artifact.version;
      for (const entry of readdirSync(root)) {
        if (/^(?:agent-desktop|cua-driver)-v\d+\.\d+\.\d+$/.test(entry) && join(root, entry) !== directory(version)) {
          await rm(join(root, entry), { recursive: true, force: true }).catch(() => undefined);
        }
      }
    },
  }, onChange);
}
