import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, rename } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { BROWSER_USE_VERSION } from '../shared/browser-use';
import type { HelperStatus } from '../shared/computer-use';
import { createHelperInstaller, installHelperRelease } from './native-helper';

const windows = process.platform === 'win32';
const binary = windows ? 'agent-browser.exe' : 'agent-browser';
// Bare binaries. Windows on ARM has no upstream build.
const artifact = (target: string, bytes: number, sha256: string) => ({
  url: `https://github.com/vercel-labs/agent-browser/releases/download/v${BROWSER_USE_VERSION}/agent-browser-${target}`, bytes, sha256,
});
const releases: Partial<Record<string, ReturnType<typeof artifact>>> = {
  'linux-x64': artifact('linux-x64', 23_180_784, '5eff2baaabb337ec728e4571ccfb228ad1fb6babce529fcaf7a6062fcdec6087'),
  'linux-arm64': artifact('linux-arm64', 20_192_928, 'dcdab91ae7ce8ee3bd6a189e3e5ce41b8f713e4b07c25cb18506b984960cd224'),
  'win32-x64': artifact('win32-x64.exe', 22_651_904, '191a4a04bed6fbecc0260eb0fe73f1ab3779a9595bb74e414606b4f57a0ff120'),
};
const release = releases[`${process.platform}-${process.arch}`] ?? null;

/**
 * The pinned agent-browser and the agent's own Chrome profile, both under `<data>/browser-use`. The profile is never
 * the user's own: sign-ins made there stay there, and removing Browser Use deletes them.
 */
export function createBrowserUseInstaller(dataDirectory: string, onChange: (status: HelperStatus) => void) {
  const root = resolve(dataDirectory, 'browser-use');
  const destination = join(root, `agent-browser-v${BROWSER_USE_VERSION}`);
  const installer = createHelperInstaller({
    label: 'Browser Use', root, destination, files: [binary], release,
    unsupported: 'Browser Use requires Linux on x64 or ARM64, or Windows on x64.',
    install: (signal, onProgress) => installHelperRelease('Browser Use', destination, release!, signal, onProgress, async (file, bin) => {
      const helper = join(bin, binary);
      await rename(file, helper);
      await chmod(helper, 0o700);
      const { stdout } = await promisify(execFile)(helper, ['--version'], { timeout: 5000, maxBuffer: 4096, signal, windowsHide: true })
        .catch(() => ({ stdout: '' }));
      signal.throwIfAborted();
      if (stdout.trim() !== `agent-browser ${BROWSER_USE_VERSION}`) throw new Error('The installed Browser Use helper failed its version check.');
    }),
  }, onChange);
  return { ...installer, profileDirectory: join(root, 'profile') };
}

/**
 * The user's installed Google Chrome, which Browser Use drives: its vendor keeps it updated, and the agent's own
 * profile lets it run beside the user's Chrome. Null when it isn't installed.
 */
export function findChrome(): string | null {
  const env = process.env;
  // ponytail: standard install folders only; add the App Paths registry entry if a custom install location ever matters.
  const candidates = windows
    ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)
      .map(root => join(root!, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    : (env.PATH ?? '').split(delimiter).filter(Boolean)
      .flatMap(directory => ['google-chrome-stable', 'google-chrome'].map(name => join(directory, name)));
  return candidates.find(path => existsSync(path)) ?? null;
}
