import { managedLocalSupportsDictionary } from '../shared/managed-local-selection';
import { execFile } from 'child_process';
import { join } from 'path';
import { createGpuFailureRecord, type GpuIdentity } from './managed-local-gpu-failures';
import { z } from 'zod';
import { TranscriptionFailure } from './transcription';
import { createManagedLocalModelManager, type ManagedLocalModelManifest } from './managed-local-model';
import { createManagedLocalTranscriber } from './managed-local-runtime';
import { createManagedLocalEngine, type LocalRuntime } from './managed-local-engine';
import { startLocalRuntimeProcess } from './managed-local-process';
import { CUDA_SUPPORTED, LOCAL_MODELS, LOCAL_FORMATTING_MODEL, legacyLocalModel } from './managed-local-catalog';
import type { ManagedLocalModelSnapshot, ManagedLocalModelState, ManagedLocalTarget } from '../types/ipc';
import { managedLocalSelectionSchema, resolveManagedLocalSelection } from '../shared/managed-local-selection';
import { getConfig } from './config';
import { getManagedLocalThreadLimits, resolveManagedLocalThreads } from './managed-local-threads';

type ModelManager = ReturnType<typeof createManagedLocalModelManager>;
/** What Settings installs and deletes: model and formatter files, plus GPU libraries when selected. */
type Target = Pick<ModelManager, 'getState' | 'getInstallState' | 'getLegacy' | 'install' | 'delete' | 'deleteLegacy'> & {
  manifest: Pick<ManagedLocalModelManifest, 'id' | 'name' | 'languages' | 'downloadBytes' | 'installedBytes'>;
  parts: ModelManager[];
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
    const preference = CUDA_SUPPORTED && hasGpuBuild(settings.model) ? settings.devices[settings.model] : 'cpu';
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
        candidates.push({ model: settings.model, backend: 'cuda', modelPath, libraryPaths, formattingPath });
      } else if (preference === 'cuda') throw new TranscriptionFailure('model', 'Set up GPU acceleration files for the selected model in Settings, or choose CPU.');
    }
    if (preference !== 'cuda') {
      const cpu = await getManagedLocalModelManager({ model: settings.model, backend: 'cpu' }).getState();
      if (cpu.kind !== 'ready') throw new TranscriptionFailure('model', 'Install CPU files for the selected model in Settings. Auto needs them for fallback.');
      candidates.push({ model: settings.model, backend: 'cpu', modelPath: cpu.path, formattingPath });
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
    // The punctuation model is English only, so other languages skip downloading it.
    const formatting = model.languages.includes('English') ? [part(LOCAL_FORMATTING_MODEL)] : [];
    formatting.forEach(item => cpuParts.add(item));
    targets.set(`${model.key}:cpu`, {
      ...modelTarget(model.cpu.id, model.cpu.name, model.languages, [cpu, ...formatting], false),
      // Existing installs remain usable until the user explicitly downloads formatting support.
      getState: cpu.getState, getLegacy: cpu.getLegacy, deleteLegacy: cpu.deleteLegacy,
    });
  }
  for (const model of LOCAL_MODELS) {
    if (!model.cuda) continue;
    targets.set(`${model.key}:cuda`, modelTarget(`${model.key}-cuda`, `${model.name} GPU`, model.languages,
      [...model.cuda, LOCAL_FORMATTING_MODEL].map(item => part(item))));
  }
}

function modelTarget(id: string, name: string, languages: string[], parts: ModelManager[], preserveCpuParts = true): Target {
  let pending: ModelManager[] | null = null;
  let active: Promise<void> | null = null;
  const getInstallState = async (): Promise<ManagedLocalModelState> => {
    const states = await Promise.all(parts.map(part => part.getInstallState()));
    const error = states.find(state => state.kind === 'error');
    if (error) return { ...error, modelId: id };
    if (states.every(state => state.kind === 'ready') && states[0].kind === 'ready') return { kind: 'ready', modelId: id, path: states[0].path };
    if (!pending) return { kind: 'missing', modelId: id };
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
    install() {
      return active ??= (async () => {
        const states = await Promise.all(parts.map(part => part.getInstallState()));
        pending = parts.filter((_, index) => states[index].kind !== 'ready');
        for (const part of pending) await part.install();
      })().finally(() => { active = null; pending = null; });
    },
    async delete() {
      if (active) throw new Error('Wait for the model installation to finish before deleting it.');
      // Keep CPU model files and libraries another installed GPU setup still uses.
      for (const part of parts) {
        if (preserveCpuParts && cpuParts.has(part)) continue;
        if (!preserveCpuParts && part === parts[0]) { await part.delete(); continue; }
        const others = [...targets.values()].filter(other => other !== target && other.parts.includes(part));
        const used = await Promise.all(others.map(async other => (await other.getInstallState()).kind === 'ready'));
        if (!used.includes(true)) await part.delete();
      }
    },
  };
  return target;
}

const targetSchema = z.object({ model: managedLocalSelectionSchema.shape.model, backend: managedLocalSelectionSchema.shape.devices.shape.parakeet.exclude(['auto']) });
export function managedLocalTarget(value?: unknown): ManagedLocalTarget {
  if (value !== undefined) {
    const target = targetSchema.parse(value);
    if (target.backend === 'cuda' && !hasGpuBuild(target.model)) throw new Error('This local speech model runs on CPU only.');
    return target;
  }
  const settings = selection();
  return { model: settings.model, backend: settings.devices[settings.model] === 'cuda' ? 'cuda' : 'cpu' };
}

/** Startup calls configureManagedLocal before any lookup. */
export function getManagedLocalModelManager(target = managedLocalTarget()): Target {
  const manager = targets.get(`${target.model}:${target.backend}`);
  if (!manager) throw new Error('Managed Local is not initialized.');
  return manager;
}

export async function managedLocalSnapshot(): Promise<ManagedLocalModelSnapshot> {
  const selected = getManagedLocalModelManager();
  const catalog = await Promise.all(LOCAL_MODELS.map(async model => {
    const variant = async (backend: ManagedLocalTarget['backend']) => {
      const manager = getManagedLocalModelManager({ model: model.key, backend });
      const [state, legacy] = await Promise.all([manager.getInstallState(), manager.getLegacy()]);
      // A GPU setup only downloads the parts that are not installed yet.
      const missing = await Promise.all(manager.parts.map(async part =>
        (await part.getInstallState()).kind === 'ready' ? 0 : part.manifest.downloadBytes));
      return { downloadBytes: sum(missing),
        installedBytes: manager.manifest.installedBytes, state,
        legacy: legacy && { name: legacy.name, installedBytes: legacy.installedBytes, inUse: state.kind !== 'ready' } };
    };
    return { key: model.key, name: model.name, description: model.description, languages: [...model.languages],
      cpu: await variant('cpu'), cuda: CUDA_SUPPORTED && model.cuda ? await variant('cuda') : undefined };
  }));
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
  await getManagedLocalModelManager(target).install();
  revision++;
  const settings = selection();
  const device = settings.devices[target.model];
  const cpuReady = (await getManagedLocalModelManager({ model: target.model, backend: 'cpu' }).getState()).kind === 'ready';
  if (!managedLocalTranscriber.isBusy() && settings.model === target.model
    && (device === target.backend || device === 'auto' && cpuReady)) {
    await managedLocalTranscriber.warmup();
  }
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

function hasGpuBuild(model: ManagedLocalTarget['model']): boolean {
  return LOCAL_MODELS.some(item => item.key === model && item.cuda);
}
