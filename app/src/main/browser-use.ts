import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, lstatSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { BROWSER_USE_VERSION } from '../shared/browser-use';
import { download } from './computer-use';
import { replaceDirectory } from './managed-local-model';

const windows = process.platform === 'win32';
const binary = windows ? 'agent-browser.exe' : 'agent-browser';
// agent-browser releases bare binaries without checksums; these were measured from the v0.45.0 assets.
// Windows on ARM has no upstream binary.
const artifact = (target: string, bytes: number, sha256: string) => ({
  url: `https://github.com/vercel-labs/agent-browser/releases/download/v${BROWSER_USE_VERSION}/agent-browser-${target}`, bytes, sha256,
});
const releases: Partial<Record<string, ReturnType<typeof artifact>>> = {
  'linux-x64': artifact('linux-x64', 23_180_784, '5eff2baaabb337ec728e4571ccfb228ad1fb6babce529fcaf7a6062fcdec6087'),
  'linux-arm64': artifact('linux-arm64', 20_192_928, 'dcdab91ae7ce8ee3bd6a189e3e5ce41b8f713e4b07c25cb18506b984960cd224'),
  'win32-x64': artifact('win32-x64.exe', 22_651_904, '191a4a04bed6fbecc0260eb0fe73f1ab3779a9595bb74e414606b4f57a0ff120'),
};

/**
 * Where browser use keeps its pinned helper and the agent's own Chrome profile, under the app's data directory.
 * The profile is never the user's own browser profile: logins made there stay there.
 */
export function browserUsePaths(dataDirectory: string) {
  const root = resolve(dataDirectory, 'browser-use');
  const directory = join(root, `agent-browser-v${BROWSER_USE_VERSION}`);
  return { root, executable: join(directory, binary), directory, profile: join(root, 'profile') };
}

/** The verified helper, downloading it first when absent. Null where agent-browser ships no binary. */
export async function installBrowserUse(dataDirectory: string, signal: AbortSignal): Promise<string | null> {
  const release = releases[`${process.platform}-${process.arch}`];
  if (!release) return null;
  const { root, directory, executable } = browserUsePaths(dataDirectory);
  try {
    const file = lstatSync(executable);
    if (file.isFile() && (windows || (file.mode & 0o100) !== 0)) return executable;
  } catch { /* absent */ }
  await mkdir(root, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(root, '.stage-'));
  try {
    const hash = createHash('sha256');
    let received = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > release.bytes) return callback(new Error('The browser use helper is larger than expected.'));
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    const staged = join(staging, binary);
    await pipeline(await download(new URL(release.url), signal, 'browser use'), meter, createWriteStream(staged, { flags: 'wx', mode: 0o700 }), { signal });
    if (received !== release.bytes || hash.digest('hex') !== release.sha256) throw new Error('The browser use download failed its integrity check.');
    await chmod(staged, 0o700);
    const { stdout } = await promisify(execFile)(staged, ['--version'], { timeout: 5000, maxBuffer: 4096, signal });
    if (stdout.trim() !== `agent-browser ${BROWSER_USE_VERSION}`) throw new Error('The browser use helper failed its version check.');
    await replaceDirectory(staging, directory);
    return executable;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/**
 * The user's installed Google Chrome, a prerequisite for Browser Use: its vendor keeps it updated, and the agent's
 * own profile lets it run beside the user's Chrome. Null when it isn't installed.
 */
export function findChrome(env: NodeJS.ProcessEnv = process.env): string | null {
  // ponytail: standard install folders only; add the App Paths registry entry if a custom install location ever matters.
  const candidates = windows
    ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)
      .map(root => join(root!, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    : (env.PATH ?? '').split(delimiter).filter(Boolean)
      .flatMap(directory => ['google-chrome-stable', 'google-chrome'].map(name => join(directory, name)));
  return candidates.find(path => existsSync(path)) ?? null;
}
