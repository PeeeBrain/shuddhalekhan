import { managedLocalDevice, managedLocalModelSchema, managedLocalSupportsDictionary } from '../shared/managed-local-selection';
import { execFile } from 'child_process';
import { join } from 'path';
import { createGpuFailureRecord, type GpuIdentity } from './managed-local-gpu-failures';
import { z } from 'zod';
import { TranscriptionFailure } from './transcription';
import { createManagedLocalModelManager, InstallCancelled, type ManagedLocalModelManifest } from './managed-local-model';
import { createManagedLocalTranscriber } from './managed-local-runtime';
import { createManagedLocalEngine, type LocalRuntime } from './managed-local-engine';
import { startLocalRuntimeProcess } from './managed-local-process';
import { CUDA_SUPPORTED, LOCAL_MODELS, LOCAL_FORMATTING_MODEL, legacyLocalModel, localModelFiles } from './managed-local-catalog';
import type { ManagedLocalModelSnapshot, ManagedLocalModelState, ManagedLocalTarget } from '../types/ipc';
import { resolveManagedLocalSelection } from '../shared/managed-local-selection';
import { getConfig } from './config';
import { localModelInfo } from '../shared/local-models';
import { getManagedLocalThreadLimits, resolveManagedLocalThreads } from './managed-local-threads';

type ModelManager = ReturnType<typeof createManagedLocalModelManager>;
/** What Settings installs and deletes: model and formatter files, plus GPU libraries when selected. */
type Target = Pick<ModelManager, 'getState' | 'getInstallState' | 'getLegacy' | 'install' | 'cancel' | 'delete' | 'deleteLegacy'> & {
  manifest: Pick<ManagedLocalModelManifest, 'id' | 'name' | 'languages' | 'downloadBytes' | 'installedBytes'>;
  parts: ModelManager[];
  /** Every part of an install in progress, including ones already on disk it will use; empty once cancelled. */
  installing(): readonly ModelManager[];
};

const GPU_UNAVAILABLE_MESSAGE = 'GPU acceleration is available on Windows and Linux x64 only.';
const targets = new Map<string, Target>();
const cpuParts = new Set<ModelManager>();
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
let revision = 0;
let publish: (state: ManagedLocalModelState) => void = () => {};
let runtimeStatus: ManagedLocalModelSnapshot['runtime'] = { status: 'idle', backend: null, message: '' };
let runtimeSettings = '';
let gpuFailuresPath: string | null = null;
const selection = () => resolveManagedLocalSelection(getConfig().managedLocal);
const selectionKey = (settings = { selection: selection(), numThreads: resolveManagedLocalThreads(getConfig().managedLocalThreads) }) =>
  JSON.stringify({ selection: settings.selection, numThreads: settings.numThreads });

export const managedLocalTranscriber = createManagedLocalEngine({
  getSettings: () => ({ selection: selection(), numThreads: resolveManagedLocalThreads(getConfig().managedLocalThreads), revision,
    contextual: managedLocalSupportsDictionary(selection().model) && getConfig().dictionary.length > 0 }),
  async getCandidates(settings) {
    // Upstream CUDA builds exist for Windows and Linux x64 only; elsewhere a GPU choice runs on CPU.
    const preference = CUDA_SUPPORTED ? managedLocalDevice(settings) : 'cpu';
    const { engine } = localModelFiles(settings.model);
    const candidates: LocalRuntime[] = [];
    const formatting = getManagedLocalModelManager({ model: settings.model, backend: 'cpu' }).parts
      .find(part => part.manifest.id === LOCAL_FORMATTING_MODEL.id);
    const formattingState = await formatting?.getInstallState();
    const formattingPath = formattingState?.kind === 'ready' ? formattingState.path : undefined;
    if (preference !== 'cpu') {
      const parts = await Promise.all(getManagedLocalModelManager({ model: settings.model, backend: 'cuda' }).parts
        .filter(part => part.manifest.id !== LOCAL_FORMATTING_MODEL.id)
        .map(async part => { const state = await part.getInstallState(); return state.kind === 'ready' ? state.path : null; }));
      const [modelPath, ...libraryPaths] = parts;
      if (modelPath && libraryPaths.every(path => path !== null)) {
        candidates.push({ model: settings.model, engine, backend: 'cuda', modelPath, libraryPaths, formattingPath });
      } else if (preference === 'cuda') throw new TranscriptionFailure('model', 'Set up GPU acceleration files for the selected model in Settings, or choose CPU.');
    }
    if (preference !== 'cuda') {
      const cpu = await getManagedLocalModelManager({ model: settings.model, backend: 'cpu' }).getState();
      if (cpu.kind !== 'ready') throw new TranscriptionFailure('model', 'Install CPU files for the selected model in Settings. Auto needs them for fallback.');
      candidates.push({ model: settings.model, engine, backend: 'cpu', modelPath: cpu.path, formattingPath });
    }
    return candidates;
  },
  createWorker: (runtime, numThreads) => createManagedLocalTranscriber({
    getModelPath: async () => runtime.modelPath, numThreads, runtime,
    startProcess: () => startLocalRuntimeProcess(runtime),
  }),
  onStatus(status, settings) {
    runtimeStatus = status;
    runtimeSettings = selectionKey(settings);
    void getManagedLocalModelManager().getState().then(publish).catch(error => console.warn('Could not publish Managed Local status:', error));
  },
  gpuFailures: createGpuFailureRecord({
    getPath: () => gpuFailuresPath,
    getIdentity: async () => (await probeGpu()).identity,
  }),
});

export function configureManagedLocal({
  root,
  onStateChanged,
}: {
  root: string;
  onStateChanged: (state: ManagedLocalModelState) => void;
}): void {
  if (targets.size) return;
  publish = onStateChanged;
  gpuFailuresPath = join(root, 'gpu-failures.json');
  // Parts are shared by id, so CUDA libraries download once and Granite GPU reuses the CPU model file.
  const parts = new Map<string, ModelManager>();
  const part = (manifest: ManagedLocalModelManifest, legacy?: ReturnType<typeof legacyLocalModel>) => {
    const key = `${manifest.id}-${manifest.version}`;
    let manager = parts.get(key);
    if (!manager) parts.set(key, manager = createManagedLocalModelManager({ root, manifest, legacy, onStateChanged }));
    return manager;
  };
  for (const model of LOCAL_MODELS) {
    const cpu = part(model.cpu, legacyLocalModel(model.key));
    cpuParts.add(cpu);
    const formatting = model.formatting ? [part(LOCAL_FORMATTING_MODEL)] : [];
    formatting.forEach(item => cpuParts.add(item));
    // Assigned in place: cancel and delete compare targets by identity.
    const target = modelTarget(model.cpu.id, model.cpu.name, model.cpu.languages, [cpu, ...formatting], false);
    const deleteCpu = target.delete;
    targets.set(`${model.key}:cpu`, Object.assign(target, {
      // Existing installs remain usable until the user explicitly downloads formatting support.
      getState: cpu.getState, getLegacy: cpu.getLegacy, deleteLegacy: cpu.deleteLegacy,
      async delete() {
        await deleteCpu();
        // A transcribe.cpp GPU setup runs this same model file, so it can no longer be deleted on its own:
        // remove its GPU libraries here unless another setup still uses them (installed without formatting counts).
        const gpu = targets.get(`${model.key}:cuda`);
        if (!gpu?.parts.includes(cpu)) return;
        for (const part of gpu.parts.filter(item => !cpuParts.has(item))) {
          const others = [...targets.values()].filter(other => other !== gpu && other.parts.includes(part));
          const used = await Promise.all(others.map(async other => other.installing().includes(part) || (await other.getState()).kind === 'ready'));
          if (!used.includes(true)) await part.delete();
        }
      },
    }));
  }
  for (const model of LOCAL_MODELS) {
    targets.set(`${model.key}:cuda`, modelTarget(`${model.key}-cuda`, `${model.cpu.name} GPU`, model.cpu.languages,
      [...model.cuda, ...model.formatting ? [LOCAL_FORMATTING_MODEL] : []].map(item => part(item))));
  }
}

function modelTarget(id: string, name: string, languages: string[], parts: ModelManager[], preserveCpuParts = true): Target {
  let pending: ModelManager[] | null = null;
  let active: Promise<void> | null = null;
  let cancelled = false;
  const getInstallState = async (): Promise<ManagedLocalModelState> => {
    const states = await Promise.all(parts.map(part => part.getInstallState()));
    const error = states.find(state => state.kind === 'error');
    if (error) return { ...error, modelId: id };
    if (states.every(state => state.kind === 'ready') && states[0].kind === 'ready') return { kind: 'ready', modelId: id, path: states[0].path };
    // A cancelled install may still be waiting on a part another install shares; it is no longer downloading.
    if (!pending || cancelled) return { kind: 'missing', modelId: id };
    if (states.some(state => state.kind === 'installing')) return { kind: 'installing', modelId: id };
    // One progress bar across the parts this install started with.
    const progress = pending.map(part => {
      const state = states[parts.indexOf(part)];
      return state.kind === 'ready' ? part.manifest.downloadBytes : state.kind === 'downloading' ? state.downloadedBytes : 0;
    });
    return { kind: 'downloading', modelId: id, downloadedBytes: sum(progress), totalBytes: sum(pending.map(part => part.manifest.downloadBytes)) };
  };
  const target: Target = {
    manifest: { id, name, languages, downloadBytes: sum(parts.map(part => part.manifest.downloadBytes)),
      installedBytes: sum(parts.filter(part => !preserveCpuParts || !cpuParts.has(part)).map(part => part.manifest.installedBytes)) },
    parts,
    getInstallState,
    async getState() {
      const speech = parts.filter(part => part.manifest.id !== LOCAL_FORMATTING_MODEL.id);
      const states = await Promise.all(speech.map(part => part.getInstallState()));
      return states.every(state => state.kind === 'ready') && states[0]?.kind === 'ready'
        ? { kind: 'ready', modelId: id, path: states[0].path }
        : getInstallState();
    },
    getLegacy: async () => null,
    deleteLegacy: async () => {},
    installing: () => active && !cancelled ? parts : [],
    install() {
      // Downloading again resumes an install that was cancelled while it waited on a shared part.
      cancelled = false;
      return active ??= (async () => {
        const states = await Promise.all(parts.map(part => part.getInstallState()));
        pending = parts.filter((_, index) => states[index].kind !== 'ready');
        for (const part of pending) {
          if (cancelled) throw new InstallCancelled();
          await part.install();
        }
        if (cancelled) throw new InstallCancelled();
      })().finally(() => { active = null; pending = null; });
    },
    async cancel() {
      const running = active;
      if (!running) return;
      // Parts that finished stay installed; a later install downloads only what is still missing.
      // A part another install is also waiting for keeps downloading for that install.
      // Such an install stops after that part instead of holding this call open until then.
      cancelled = true;
      const others = [...targets.values()].filter(other => other !== target);
      const shared = (part: ModelManager) => others.some(other => other.installing().includes(part));
      const waiting = pending ?? [];
      await Promise.all(waiting.filter(part => !shared(part)).map(part => part.cancel()));
      if (!waiting.some(shared)) await running.catch(() => {});
    },
    async delete() {
      // A GPU setup downloads the CPU model file first, so it may be installing parts this delete removes.
      if (active || [...targets.values()].some(other => other.installing().some(part => parts.includes(part)))) {
        throw new Error('Wait for the model installation to finish before deleting it.');
      }
      // Keep CPU model files and libraries another installed GPU setup still uses.
      for (const part of parts) {
        if (preserveCpuParts && cpuParts.has(part)) continue;
        if (!preserveCpuParts && part === parts[0]) { await part.delete(); continue; }
        // A GPU setup made only of parts this delete removes goes with it: every transcribe.cpp model
        // shares one GPU runtime, so it must not keep that runtime alive for the others.
        const others = [...targets.values()].filter(other => other !== target && other.parts.includes(part)
          && !(preserveCpuParts && other.parts.every(item => cpuParts.has(item) || parts.includes(item))));
        const used = await Promise.all(others.map(async other => (await other.getInstallState()).kind === 'ready'));
        if (!used.includes(true)) await part.delete();
      }
    },
  };
  return target;
}

const targetSchema = z.object({ model: managedLocalModelSchema, backend: z.enum(['cpu', 'cuda']) });
export function managedLocalTarget(value?: unknown): ManagedLocalTarget {
  if (value !== undefined) return targetSchema.parse(value);
  const settings = selection();
  return { model: settings.model, backend: managedLocalDevice(settings) === 'cuda' ? 'cuda' : 'cpu' };
}

/** Startup calls configureManagedLocal before any lookup. */
export function getManagedLocalModelManager(target = managedLocalTarget()): Target {
  const manager = targets.get(`${target.model}:${target.backend}`);
  if (!manager) throw new Error('Managed Local is not initialized.');
  return manager;
}

export async function managedLocalSnapshot(): Promise<ManagedLocalModelSnapshot> {
  const selected = getManagedLocalModelManager();
  const variant = async (key: string, backend: ManagedLocalTarget['backend']) => {
    const manager = getManagedLocalModelManager({ model: key, backend });
    const [state, legacy] = await Promise.all([manager.getInstallState(), manager.getLegacy()]);
    // A GPU setup only downloads the parts that are not installed yet.
    const missing = await Promise.all(manager.parts.map(async part =>
      (await part.getInstallState()).kind === 'ready' ? 0 : part.manifest.downloadBytes));
    return { downloadBytes: sum(missing),
      installedBytes: manager.manifest.installedBytes, state,
      legacy: legacy && { name: legacy.name, installedBytes: legacy.installedBytes, inUse: state.kind !== 'ready' } };
  };
  // Settings bundles every model's description, so only built-ins, the selection, and models whose files
  // exist or are downloading cross IPC; Settings refetches this on every progress event.
  const { model: selectedKey } = selection();
  const relevant = await Promise.all(LOCAL_MODELS.map(async model => model.key === selectedKey
    || localModelInfo(model.key)?.builtIn
    || (await getManagedLocalModelManager({ model: model.key, backend: 'cpu' }).parts[0].getInstallState()).kind !== 'missing'));
  const catalog = await Promise.all(LOCAL_MODELS.filter((_, index) => relevant[index]).map(async model => ({ key: model.key,
    cpu: await variant(model.key, 'cpu'), cuda: CUDA_SUPPORTED ? await variant(model.key, 'cuda') : undefined })));
  // Primary state is what the next recording can use, so upgraded installs stay ready on their previous files.
  const state = await selected.getState();
  const legacy = state.kind === 'ready' && state.modelId !== selected.manifest.id ? await selected.getLegacy() : null;
  const model = legacy ?? selected.manifest;
  return {
    model: { id: model.id, name: model.name, languages: [...model.languages],
      downloadBytes: model.downloadBytes, installedBytes: model.installedBytes },
    state, inference: getManagedLocalThreadLimits(), catalog,
    runtime: runtimeSettings === selectionKey() ? runtimeStatus
      : { status: 'idle', backend: null, message: '' },
    gpu: await gpuInfo(),
  };
}

export async function installManagedLocalModel(value?: unknown): Promise<ManagedLocalModelSnapshot> {
  const target = managedLocalTarget(value);
  if (target.backend === 'cuda' && !CUDA_SUPPORTED) throw new Error(GPU_UNAVAILABLE_MESSAGE);
  try {
    await getManagedLocalModelManager(target).install();
  } catch (error) {
    // Cancel is a finished request, not a failure: Settings shows the model as not downloaded.
    if (error instanceof InstallCancelled) return managedLocalSnapshot();
    throw error;
  }
  revision++;
  const settings = selection();
  const device = managedLocalDevice(settings, target.model);
  const cpuReady = (await getManagedLocalModelManager({ model: target.model, backend: 'cpu' }).getState()).kind === 'ready';
  if (!managedLocalTranscriber.isBusy() && settings.model === target.model
    && (device === target.backend || device === 'auto' && cpuReady)) {
    await managedLocalTranscriber.warmup();
  }
  return managedLocalSnapshot();
}

/** Stops a download and discards its partial files; parts that already finished stay installed. */
export async function cancelManagedLocalModel(value?: unknown): Promise<ManagedLocalModelSnapshot> {
  await getManagedLocalModelManager(managedLocalTarget(value)).cancel();
  return managedLocalSnapshot();
}

export async function deleteManagedLocalModel(value?: unknown): Promise<ManagedLocalModelSnapshot> {
  if (managedLocalTranscriber.isBusy()) throw new Error('Finish the current recording before deleting local model files.');
  const target = managedLocalTarget(value);
  const legacy = z.object({ legacy: z.literal(true).optional() }).parse(value ?? {}).legacy;
  await managedLocalTranscriber.shutdown();
  const manager = getManagedLocalModelManager(target);
  await (legacy ? manager.deleteLegacy() : manager.delete());
  revision++;
  return managedLocalSnapshot();
}

type GpuProbe = ManagedLocalModelSnapshot['gpu'] & { identity: GpuIdentity | null };
let gpu: Promise<GpuProbe> | null = null;
/** Read once per launch, so a driver installed while the app runs is seen after a restart. */
function probeGpu(): Promise<GpuProbe> {
  return gpu ??= new Promise(resolve => {
    if (!CUDA_SUPPORTED) return resolve({ name: null, message: GPU_UNAVAILABLE_MESSAGE, identity: null });
    execFile('nvidia-smi', ['--query-gpu=uuid,driver_version,name', '--format=csv,noheader'], { windowsHide: true, timeout: 3000 }, (error, stdout) => {
      const rows = error ? [] : stdout.trim().split(/\r?\n/).map(line => line.split(', '));
      const [first] = rows;
      const name = first?.slice(2).join(', ') || null;
      resolve({ name, message: name ? '' : 'No NVIDIA GPU detected.',
        // Sorted: enumeration order can change across reboots without the hardware changing.
        identity: first?.[1] ? { device: rows.map(([uuid]) => uuid).sort().join(','), driver: first[1] } : null });
    });
  });
}
const gpuInfo = async (): Promise<ManagedLocalModelSnapshot['gpu']> => {
  const { name, message } = await probeGpu();
  return { name, message };
};
