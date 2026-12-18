import type { ManagedLocalTarget } from '../types/ipc';
import { createHash } from 'crypto';
import { spawn } from 'child_process';
import { createReadStream, readFileSync, writeFileSync } from 'fs';
import {
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  stat,
} from 'fs/promises';
import { isAbsolute, join, normalize, relative, sep } from 'path';
import type { OfflineRecognizerConfig } from 'sherpa-onnx-node';
import type { ManagedLocalModelState } from '../types/ipc';
import { localBpeVocabulary } from './managed-local-vocabulary';

/** One upstream artifact: an archive (optionally only `include` members) or a set of plain files. */
export type ManagedLocalModelManifest = {
  id: string;
  version: string;
  name: string;
  downloadBytes: number;
  installedBytes: number;
  languages: string[];
  requiredFiles: string[];
} & (
  | { artifactUrl: string; sha256: string; archiveRoot: string; include?: string[] }
  | { files: Array<{ name: string; url: string; sha256: string; bytes: number }> }
);

/** Files a previous release installed for this slot. Used in place until the replacement installs; removed only on request. */
export type ManagedLocalLegacyModel = Pick<ManagedLocalModelManifest,
  'id' | 'version' | 'name' | 'downloadBytes' | 'installedBytes' | 'languages' | 'requiredFiles'>;

export const MANAGED_LOCAL_MODEL = {
  id: 'parakeet-unified-en-0.6b-int8',
  version: '1',
  name: 'Recommended local speech model',
  downloadBytes: 501_350_460,
  installedBytes: 664_000_000,
  languages: ['English'],
  artifactUrl: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming.tar.bz2',
  sha256: '99f63605b3a85a54c250c0869670a687b7d6598a47bf2421515e1f839a76e150',
  archiveRoot: 'sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming',
  requiredFiles: ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'],
} satisfies ManagedLocalModelManifest;

// ONNX Runtime's memory arena keeps each decode's ~250 MB of scratch resident, and its spinning
// worker threads burn several times the decode's CPU while waiting for work.
const ORT_SESSION_OPTIONS = [
  'EnableCpuMemArena=0',
  'SessionConfig.session.intra_op.allow_spinning=0',
  'SessionConfig.session.inter_op.allow_spinning=0',
].join('\n');

/** Recognizer settings shared by the local STT worker and the eval harness, so evals measure what users run. */
export function managedLocalRecognizerConfig(modelPath: string, numThreads: number, backend: ManagedLocalTarget['backend'] = 'cpu', contextual = false): OfflineRecognizerConfig {
  // sherpa-onnx reads session options only from a file named by the provider string.
  const sessionOptions = join(modelPath, 'ort-session.cfg');
  writeFileSync(sessionOptions, backend === 'cpu' ? ORT_SESSION_OPTIONS : `${ORT_SESSION_OPTIONS}\nLogSeverityLevel=0\narena_extend_strategy=kSameAsRequested\ncudnn_conv_use_max_workspace=0\ncudnn_conv_algo_search=HEURISTIC`);
  const suffix = backend === 'cpu' ? '.int8.onnx' : '.onnx';
  const bpeVocab = join(modelPath, 'hotwords.vocab');
  if (contextual) writeFileSync(bpeVocab, localBpeVocabulary(readFileSync(join(modelPath, 'tokens.txt'), 'utf8')));
  return {
    decodingMethod: contextual ? 'modified_beam_search' : 'greedy_search',
    maxActivePaths: 4,
    hotwordsScore: 0.75,
    featConfig: { sampleRate: 16_000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(modelPath, `encoder${suffix}`),
        decoder: join(modelPath, `decoder${suffix}`),
        joiner: join(modelPath, `joiner${suffix}`),
      },
      tokens: join(modelPath, 'tokens.txt'),
      numThreads,
      provider: `${backend}:${sessionOptions}`,
      modelType: 'nemo_transducer',
      debug: false,
      ...(contextual ? { modelingUnit: 'bpe' as const, bpeVocab } : {}),
    },
  };
}

type FetchArtifact = (url: string, init: RequestInit) => Promise<Response>;

/** Thrown by install() when cancel() stopped it. */
export class InstallCancelled extends Error {
  constructor() { super('Download cancelled.'); }
}
type ExtractArchive = (archivePath: string, stagingPath: string, include?: string[]) => Promise<void>;

export function createManagedLocalModelManager({
  root,
  manifest = MANAGED_LOCAL_MODEL,
  legacy,
  fetchArtifact = fetch,
  extractArchive = extractTar,
  onStateChanged = () => {},
}: {
  root: string;
  manifest?: ManagedLocalModelManifest;
  legacy?: ManagedLocalLegacyModel;
  fetchArtifact?: FetchArtifact;
  extractArchive?: ExtractArchive;
  onStateChanged?: (state: ManagedLocalModelState) => void;
}) {
  const installPath = join(root, `${manifest.id}-${manifest.version}`);
  const partialPath = join(root, `${manifest.id}-${manifest.version}.partial`);
  const stagingPath = join(root, `${manifest.id}-${manifest.version}.staging`);
  let current: ManagedLocalModelState = { kind: 'missing', modelId: manifest.id };
  let activeInstall: Promise<void> | null = null;
  let abort: AbortController | null = null;
  let notifiedAt = 0;

  const publish = (state: ManagedLocalModelState): void => {
    const previous = current;
    current = state;
    if (state.kind === 'downloading' && previous.kind === 'downloading'
      && state.downloadedBytes !== state.totalBytes && Date.now() - notifiedAt < 100) return;
    notifiedAt = Date.now();
    onStateChanged(state);
  };

  const legacyPath = legacy && join(root, `${legacy.id}-${legacy.version}`);

  /** Lifecycle of this manifest's own files: what install/delete act on. */
  const getInstallState = async (): Promise<ManagedLocalModelState> => {
    if (current.kind === 'downloading' || current.kind === 'installing') return current;
    if (current.kind === 'error') return current;
    if (await isValidInstall(installPath, manifest.requiredFiles)) {
      return { kind: 'ready', modelId: manifest.id, path: installPath };
    }
    return { kind: 'missing', modelId: manifest.id };
  };

  const getLegacy = async () => legacy && legacyPath && await isValidInstall(legacyPath, legacy.requiredFiles)
    ? { ...legacy, path: legacyPath } : null;

  /** Usable files: the replacement once installed, else installed legacy files (even while the replacement downloads or after it failed). */
  const getState = async (): Promise<ManagedLocalModelState> => {
    const state = await getInstallState();
    if (state.kind === 'ready') return state;
    const old = await getLegacy();
    return old ? { kind: 'ready', modelId: old.id, path: old.path } : state;
  };

  const downloads = 'files' in manifest
    ? manifest.files.map(file => ({ ...file, path: `${partialPath}-${file.name}` }))
    : [{ url: manifest.artifactUrl, sha256: manifest.sha256, bytes: manifest.downloadBytes, path: partialPath }];

  /** Resumable download of one file into its partial path, verified against its pinned hash. */
  const download = async ({ url, sha256: expected, bytes, path }: typeof downloads[number], progress: (bytes: number) => void, signal: AbortSignal) => {
    let resumeAt = await fileSize(path);
    if (resumeAt > bytes) {
      await rm(path, { force: true });
      resumeAt = 0;
    }
    progress(resumeAt);
    if (resumeAt !== bytes) {
      const response = await fetchArtifact(url, {
        headers: resumeAt > 0 ? { Range: `bytes=${resumeAt}-` } : {},
        signal: AbortSignal.any([AbortSignal.timeout(30 * 60_000), signal]),
      });
      if (!response.ok || !response.body) {
        throw new Error(`Model download failed with HTTP ${response.status}.`);
      }
      const append = resumeAt > 0 && response.status === 206;
      if (append && !response.headers.get('Content-Range')?.startsWith(`bytes ${resumeAt}-`)) {
        throw new Error('The model server returned an invalid download range. Retry the download.');
      }
      const file = await open(path, append ? 'a' : 'w');
      let downloadedBytes = append ? resumeAt : 0;
      let oversized = false;
      try {
        const reader = response.body.getReader();
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          downloadedBytes += chunk.value.byteLength;
          if (downloadedBytes > bytes) {
            oversized = true;
            await reader.cancel();
            break;
          }
          await file.write(chunk.value);
          progress(downloadedBytes);
        }
      } finally {
        await file.close();
      }
      if (oversized) {
        await rm(path, { force: true });
        throw new Error('The model download was larger than expected. Retry the download.');
      }
    }
    if (await sha256(path) !== expected) {
      await rm(path, { force: true });
      throw new Error('The downloaded model failed its integrity check. Retry the download.');
    }
  };

  const runInstall = async (signal: AbortSignal): Promise<void> => {
    await mkdir(root, { recursive: true });
    try {
      let done = 0;
      for (const file of downloads) {
        await download(file, bytes => publish({
          kind: 'downloading', modelId: manifest.id, downloadedBytes: done + bytes, totalBytes: manifest.downloadBytes,
        }), signal);
        done += file.bytes;
      }
      if (signal.aborted) throw new InstallCancelled();

      publish({ kind: 'installing', modelId: manifest.id });
      await rm(stagingPath, { recursive: true, force: true });
      await mkdir(stagingPath, { recursive: true });
      let extractedPath = stagingPath;
      if ('files' in manifest) {
        for (const file of manifest.files) await rename(`${partialPath}-${file.name}`, join(stagingPath, file.name));
      } else {
        extractedPath = join(stagingPath, manifest.archiveRoot);
        await extractArchive(partialPath, stagingPath, manifest.include);
      }
      if (!await isValidInstall(extractedPath, manifest.requiredFiles)) {
        throw new Error('The model archive is missing required files. Repair the installation.');
      }
      await rejectLinks(extractedPath);
      await replaceDirectory(extractedPath, installPath);
      await rm(stagingPath, { recursive: true, force: true });
      await Promise.all(downloads.map(file => rm(file.path, { force: true })));
      publish({ kind: 'ready', modelId: manifest.id, path: installPath });
    } catch (error) {
      await rm(stagingPath, { recursive: true, force: true });
      if (signal.aborted) {
        await Promise.all(downloads.map(file => rm(file.path, { force: true })));
        publish({ kind: 'missing', modelId: manifest.id });
        throw new InstallCancelled();
      }
      const message = error instanceof Error ? error.message : 'Model installation failed.';
      const partial = (await Promise.all(downloads.map(file => fileSize(file.path)))).some(size => size > 0);
      publish({ kind: 'error', modelId: manifest.id, message, action: partial ? 'resume' : 'retry' });
      throw error;
    }
  };

  return {
    manifest,
    getState,
    getInstallState,
    getLegacy,
    async deleteLegacy(): Promise<void> {
      if (!legacyPath) return;
      await rm(legacyPath, { recursive: true, force: true });
      publish(await getInstallState());
    },
    install(): Promise<void> {
      if (activeInstall && !abort?.signal.aborted) return activeInstall;
      // A cancelled attempt still cleaning up belongs to whoever cancelled it: start afresh once it settles.
      const previous = activeInstall?.catch(() => {});
      const controller = abort = new AbortController();
      const attempt: Promise<void> = (async () => {
        await previous;
        await runInstall(controller.signal);
      })().finally(() => {
        if (activeInstall !== attempt) return;
        activeInstall = null;
        abort = null;
      });
      return activeInstall = attempt;
    },
    /** Stops the download and removes its partial files. Extraction, once started, finishes. */
    async cancel(): Promise<void> {
      abort?.abort();
      await activeInstall?.catch(() => {});
    },
    async delete(): Promise<void> {
      if (activeInstall) throw new Error('Wait for the model installation to finish before deleting it.');
      await rm(installPath, { recursive: true, force: true });
      await rm(partialPath, { force: true });
      await rm(stagingPath, { recursive: true, force: true });
      publish({ kind: 'missing', modelId: manifest.id });
    },
    reportFailure(message: string): void {
      publish({ kind: 'error', modelId: manifest.id, message, action: 'repair' });
    },
  };
}

export async function replaceDirectory(replacementPath: string, currentPath: string): Promise<void> {
  const backupPath = `${currentPath}.backup`;
  await rm(backupPath, { recursive: true, force: true });
  const hadCurrent = await pathExists(currentPath);
  if (hadCurrent) await rename(currentPath, backupPath);
  try {
    await rename(replacementPath, currentPath);
  } catch (error) {
    if (hadCurrent) await rename(backupPath, currentPath);
    throw error;
  }
  await rm(backupPath, { recursive: true, force: true });
}

export function validateArchiveEntries(entries: string[]): void {
  for (const entry of entries) {
    const normalized = normalize(entry.replace(/\\/g, '/'));
    if (
      !entry
      // Member names are passed to tar/unzip as arguments; neither would treat a leading "-" as a name.
      || entry.startsWith('-')
      || isAbsolute(entry)
      || normalized === '..'
      || normalized.startsWith(`..${sep}`)
      || /^[A-Za-z]:/.test(entry)
    ) {
      throw new Error('The archive contains an unsafe path.');
    }
  }
}

/**
 * Maps wanted paths (exact, or with `*` such as `bin/*.dll`) to members as the
 * archive spells them ("./dir/file" or "dir/file"): bsdtar matches either form,
 * GNU tar only the exact one.
 */
export function selectArchiveMembers(listing: string[], include: string[]): string[] {
  const patterns = include.map((path) => new RegExp(`^${path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)); // `*` spans `/`, as bsdtar's does
  const names = listing.map((entry) => entry.replace(/^\.\//, ''));
  if (!patterns.every((pattern) => names.some((name) => pattern.test(name)))) {
    throw new Error('The archive is missing expected files.');
  }
  return listing.filter((_, index) => patterns.some((pattern) => pattern.test(names[index])));
}

/**
 * Windows' bsdtar detects tar.bz2, tar.gz, and zip (Python wheels) on its own. GNU tar cannot read zip,
 * so Linux extracts wheels with unzip, whose `-Z` listing uses the same `ls -l` style as `tar -tv`.
 */
export async function extractTar(archivePath: string, stagingPath: string, include: string[] = [], exactRegularFiles = false): Promise<void> {
  const zip = process.platform !== 'win32' && await isZip(archivePath);
  if (exactRegularFiles && zip) throw new Error('The archive must be a gzip-compressed tar file.');
  const run = (args: string[]) => runArchiver(zip ? 'unzip' : 'tar', exactRegularFiles ? ['-z', ...args] : args);
  const listing = (await run(zip ? ['-Z1', archivePath] : ['-tf', archivePath])).split(/\r?\n/).filter(Boolean);
  const members = selectArchiveMembers(listing, include);
  validateArchiveEntries(listing);
  if (exactRegularFiles && (listing.length !== include.length || !include.every(name => listing.includes(name)))) {
    throw new Error('The archive has unexpected files.');
  }
  const verbose = (await run([zip ? '-Z' : '-tvf', archivePath, ...members])).split(/\r?\n/).filter(Boolean);
  if ((exactRegularFiles && verbose.length !== members.length) || verbose.some(line => line[0] !== '-' && (exactRegularFiles || line[0] !== 'd'))) {
    throw new Error('The archive contains unsupported links or device entries.');
  }
  await run(zip ? ['-qo', archivePath, ...members, '-d', stagingPath] : ['-xf', archivePath, '-C', stagingPath, ...members]);
}

async function isZip(path: string): Promise<boolean> {
  const file = await open(path, 'r');
  try {
    const { buffer } = await file.read(Buffer.alloc(4), 0, 4, 0);
    return buffer.toString('latin1') === 'PK\x03\x04';
  } finally {
    await file.close();
  }
}

function runArchiver(command: 'tar' | 'unzip', args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // Windows' own bsdtar; a GNU tar earlier on PATH (Git for Windows) cannot read zip or drive-letter paths.
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    // GNU tar and Info-ZIP read default options from these; the listing checks and extraction need ours only.
    const env = { ...process.env };
    for (const name of ['TAR_OPTIONS', 'UNZIP', 'UNZIPOPT', 'ZIPINFO', 'ZIPINFOOPT']) delete env[name];
    const child = spawn(command === 'tar' ? tar : command, args, { windowsHide: true, env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', (error: NodeJS.ErrnoException) => reject(command === 'unzip' && error.code === 'ENOENT'
      ? new Error('GPU setup needs the unzip command. Install unzip, then retry.') : error));
    child.on('exit', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || 'Could not extract the archive.'));
    });
  });
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function isValidInstall(path: string, requiredFiles: string[]): Promise<boolean> {
  return (await Promise.all(requiredFiles.map(async (file) => {
    try {
      return (await lstat(join(path, file))).isFile();
    } catch {
      return false;
    }
  }))).every(Boolean);
}

async function rejectLinks(root: string): Promise<void> {
  const visit = async (path: string): Promise<void> => {
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error('The model archive contains an unsafe link.');
    if (!info.isDirectory()) return;
    for (const entry of await readdir(path)) {
      const child = join(path, entry);
      const childRelative = relative(root, child);
      if (childRelative.startsWith('..') || isAbsolute(childRelative)) {
        throw new Error('The model archive contains an unsafe path.');
      }
      await visit(child);
    }
  };
  await visit(root);
}
