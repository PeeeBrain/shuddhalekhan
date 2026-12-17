import { createHash } from 'node:crypto';
import { createWriteStream, lstatSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { HelperStatus } from '../shared/computer-use';
import { replaceDirectory } from './managed-local-model';

/** A GitHub release asset with an expected length and digest. */
export type HelperRelease = { url: string; bytes: number; sha256: string };

const windows = process.platform === 'win32';
const origins = new Set([
  'https://github.com', 'https://objects.githubusercontent.com', 'https://release-assets.githubusercontent.com',
]);

export async function download(url: URL, signal: AbortSignal, label: string): Promise<ReadableStream<Uint8Array>> {
  for (let redirects = 0; redirects < 5; redirects++) {
    if (url.username || url.password || !origins.has(url.origin)) {
      throw new Error(`The ${label} download redirected to an untrusted address.`);
    }
    const response = await fetch(url, { signal, redirect: 'manual' });
    const location = response.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (response.status === 200 && response.body) return response.body;
    await response.body?.cancel();
    throw new Error(`The ${label} download failed (HTTP ${response.status}).`);
  }
  throw new Error(`The ${label} download redirected too many times.`);
}

/**
 * Downloads and verifies one release, lets `unpack` turn it into a verified `bin` folder, and only then promotes that
 * folder to `destination`. Staged on the same filesystem as the destination.
 */
export async function installHelperRelease(
  label: string,
  destination: string,
  release: HelperRelease,
  signal: AbortSignal,
  onProgress: (bytes: number) => void,
  unpack: (file: string, bin: string, staging: string) => Promise<void>,
): Promise<void> {
  const staging = await mkdtemp(join(dirname(destination), '.stage-'));
  try {
    const file = join(staging, 'download');
    const hash = createHash('sha256');
    let received = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > release.bytes) {
          callback(new Error(`The ${label} download is larger than expected.`));
          return;
        }
        hash.update(chunk);
        onProgress(received);
        callback(null, chunk);
      },
    });
    const body = await download(new URL(release.url), signal, label);
    await pipeline(body, meter, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
    if (received !== release.bytes || hash.digest('hex') !== release.sha256) {
      throw new Error(`The ${label} download failed its integrity check.`);
    }
    const bin = join(staging, 'bin');
    await mkdir(bin, { mode: 0o700 });
    signal.throwIfAborted();
    await unpack(file, bin, staging);
    signal.throwIfAborted();
    await replaceDirectory(bin, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/**
 * The install state of one helper under `root`: absent, installing (cancellable), installed or failed. Removal
 * deletes the whole root, after `disableAndClose` has stopped anything using it.
 */
export function createHelperInstaller(options: {
  label: string;
  root: string;
  destination: string | (() => string);
  /** Exactly the executables the release holds; the first is the helper. */
  files: string[];
  release: Pick<HelperRelease, 'bytes'> | null;
  installedVersion?: () => string | undefined;
  unsupported: string;
  install: (signal: AbortSignal, onProgress: (bytes: number) => void) => Promise<void>;
}, onChange: (status: HelperStatus) => void) {
  const { label, root, files, release, unsupported } = options;
  let current: HelperStatus | undefined;
  let pending: { controller: AbortController; result: Promise<HelperStatus> } | undefined;
  let removal: Promise<HelperStatus> | undefined;

  function executable() {
    if (!release || removal || (options.installedVersion && !options.installedVersion())) return undefined;
    try {
      const destination = typeof options.destination === 'string' ? options.destination : options.destination();
      if (!lstatSync(destination).isDirectory() || !files.every(name => {
        const file = lstatSync(join(destination, name));
        // Windows has no execute bit.
        return file.isFile() && (windows || (file.mode & 0o100) !== 0);
      })) return undefined;
      return join(destination, files[0]);
    } catch {
      return undefined;
    }
  }

  function status(): HelperStatus {
    if (!release) return { state: 'unsupported', reason: unsupported };
    if (current?.state === 'installing') return current;
    if (executable()) {
      if (!options.installedVersion) return { state: 'installed' };
      return { state: 'installed', version: options.installedVersion(), updateError: current?.state === 'failed' ? current.reason : undefined };
    }
    return current?.state === 'failed' ? current : { state: 'absent' };
  }

  function publish(next: HelperStatus) {
    current = next;
    const visible = status();
    onChange(visible);
    return visible;
  }

  async function install(update = false): Promise<HelperStatus> {
    if (removal) await removal;
    if (pending) return pending.result;
    const initial = status();
    if (!release || (initial.state === 'installed' && !update)) return initial;
    const version = initial.state === 'installed' ? initial.version : undefined;
    const totalBytes = options.installedVersion ? 0 : release.bytes;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
    let lastProgress = Date.now();
    publish({ state: 'installing', version, receivedBytes: 0, totalBytes });
    const result = (async () => {
      try {
        await mkdir(root, { recursive: true, mode: 0o700 });
        await options.install(signal, receivedBytes => {
          const now = Date.now();
          current = { state: 'installing', version, receivedBytes, totalBytes: release.bytes };
          if (now - lastProgress >= 200) {
            lastProgress = now;
            onChange(current);
          }
        });
        return publish({ state: 'installed' });
      } catch (error) {
        return publish(controller.signal.aborted ? { state: 'absent' } : {
          state: 'failed',
          reason: signal.aborted ? `The ${label} download timed out.` :
            error instanceof Error ? error.message : `${label} installation failed.`,
        });
      } finally {
        pending = undefined;
      }
    })();
    pending = { controller, result };
    return result;
  }

  async function cancelInstall(): Promise<void> {
    const operation = pending;
    operation?.controller.abort();
    await operation?.result;
  }

  function uninstall(disableAndClose: () => Promise<void>): Promise<HelperStatus> {
    removal ??= (async () => {
      try {
        await cancelInstall();
        await disableAndClose();
        if (!release) return status();
        // The whole root: a crashed install leaves a staging folder beside the release.
        await rm(root, { recursive: true, force: true });
        return publish({ state: 'absent' });
      } finally {
        removal = undefined;
      }
    })();
    return removal;
  }

  return { executable, status, install: () => install(), update: () => install(true), cancelInstall, uninstall };
}
