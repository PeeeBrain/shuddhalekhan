import { afterEach, describe, expect, it } from 'bun:test';
import { EventEmitter } from 'events';
import { rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createGpuFailureRecord, type GpuIdentity } from '../managed-local-gpu-failures';
import { createManagedLocalEngine, type LocalRuntime } from '../managed-local-engine';
import { createManagedLocalTranscriber } from '../managed-local-runtime';
import { resolveManagedLocalSelection } from '../../shared/managed-local-selection';

class Process extends EventEmitter {
  killed = false;
  readonly received: unknown[] = [];
  constructor(readonly runtime: LocalRuntime, readonly numThreads: number, readonly failLoad: string | false = false, readonly crashDecode = false) { super(); }
  postMessage(message: unknown) {
    this.received.push(structuredClone(message));
    if (!message || typeof message !== 'object' || !('kind' in message)) return;
    if (message.kind === 'load') queueMicrotask(() => this.emit('message', this.failLoad
      ? { kind: 'load-error', message: this.failLoad } : { kind: 'ready' }));
    if (message.kind === 'transcribe') {
      if (!('requestId' in message)) throw new Error('Missing correlation id');
      this.emit('decode');
      const reply = () => this.crashDecode ? this.emit('exit', 1) : this.emit('message', {
        kind: 'result', requestId: message.requestId, text: this.runtime.model + ':' + this.runtime.backend,
      });
      queueMicrotask(reply);
    }
  }
  kill() { this.killed = true; this.emit('exit', 0); return true; }
}

const request = { audio: new Uint8Array([1, 2]), recognition: {
  language: 'auto', task: 'transcribe' as const, script: 'native' as const, dictionary: [], removeFillerWords: false,
} };

const failuresPath = join(tmpdir(), `shuddhalekhan-gpu-failures-${process.pid}.json`);
afterEach(() => { rmSync(failuresPath, { force: true }); });

function rig({ failLoad = false, crashDecode = false, startup, identity = { device: 'GPU-1', driver: '580.1' } }: {
  failLoad?: boolean | string; crashDecode?: boolean; startup?: Promise<void>; identity?: GpuIdentity | null;
} = {}) {
  const settings = { selection: resolveManagedLocalSelection(undefined), numThreads: 1, revision: 0, contextual: false };
  const processes: Process[] = [];
  const loadError = failLoad === true ? 'CUDA initialization failed' : failLoad;
  const engine = createManagedLocalEngine({
    getSettings: () => settings,
    getCandidates: async selection => {
      await startup;
      return (selection.devices[selection.model] === 'auto' ? ['cuda', 'cpu'] as const
        : [selection.devices[selection.model] === 'cuda' ? 'cuda' : 'cpu'] as const)
        .map(backend => ({ model: selection.model, engine: 'sherpa' as const, backend, modelPath: 'model' }));
    },
    createWorker(runtime, numThreads) {
      return createManagedLocalTranscriber({ getModelPath: async () => runtime.modelPath,
        numThreads, startProcess() {
          const child = new Process(runtime, numThreads, runtime.backend === 'cuda' && loadError, runtime.backend === 'cuda' && crashDecode);
          processes.push(child);
          return child;
        }, runtime });
    },
    onStatus() {},
    gpuFailures: createGpuFailureRecord({ getPath: () => failuresPath, getIdentity: async () => identity }),
  });
  return { engine, settings, processes };
}

describe('Managed Local recording decode', () => {
  it("caps a recording at the model's hard audio limit, so a long take stops instead of failing after the user finishes", async () => {
    const { engine, settings } = rig();
    settings.selection.devices['canary-180m-flash'] = 'cpu';
    try {
      expect(engine.forRecording().capabilities.maxDurationSeconds).toBeNull();
      settings.selection.model = 'canary-180m-flash';
      expect(engine.forRecording().capabilities.maxDurationSeconds).toBe(400);
    } finally { await engine.shutdown(); }
  });

  it('decodes with the model, device and threads the recording began with, and reuses the warm worker', async () => {
    const { engine, settings, processes } = rig();
    settings.selection.devices.parakeet = 'cpu';
    settings.selection.devices.granite = 'cpu';
    try {
      const recording = engine.forRecording();
      settings.selection.model = 'granite';
      settings.numThreads = 2;
      expect(await recording.transcribe(request)).toBe('parakeet:cpu');
      expect(await engine.forRecording().transcribe(request)).toBe('granite:cpu');
      expect(await engine.forRecording().transcribe(request)).toBe('granite:cpu');
      expect(processes.map(p => [p.runtime.model, p.numThreads])).toEqual([['parakeet', 1], ['granite', 2]]);
    } finally { await engine.shutdown(); }
  });

  const backends = async (options: Parameters<typeof rig>[0], device: 'auto' | 'cuda' = 'auto') => {
    const { engine, settings, processes } = rig(options);
    settings.selection.devices.parakeet = device;
    try { await engine.forRecording().transcribe(request); } finally { await engine.shutdown(); }
    return processes.map(p => p.runtime.backend);
  };

  it('remembers a GPU failure across restarts until the driver changes or the GPU is selected again', async () => {
    expect(await backends({ failLoad: true })).toEqual(['cuda', 'cpu']);
    expect(await backends({})).toEqual(['cpu']);
    expect(await backends({ identity: { device: 'GPU-1', driver: '590.2' } })).toEqual(['cuda']);
    expect(await backends({})).toEqual(['cpu']);
    expect(await backends({}, 'cuda')).toEqual(['cuda']);
    expect(await backends({})).toEqual(['cuda']);
  });

  it('reports GPU initialization failure without silently using CPU in dedicated GPU mode', async () => {
    const { engine, settings, processes } = rig({ failLoad: true });
    settings.selection.devices.parakeet = 'cuda';
    try {
      await expect(engine.forRecording().transcribe(request)).rejects.toThrow('GPU speech recognition could not start');
      expect(processes).toHaveLength(1);
      expect(processes[0].killed).toBe(true);
    } finally { await engine.shutdown(); }
  });

  it('retries the recording on CPU with its pinned vocabulary after a GPU worker crash in Auto', async () => {
    let allowStartup!: () => void;
    const startup = new Promise<void>(resolve => { allowStartup = resolve; });
    const { engine, processes } = rig({ crashDecode: true, startup });
    const dictionary = ['Shuddhalekhan'];
    try {
      const text = engine.forRecording().transcribe({ ...request, recognition: { ...request.recognition, dictionary } });
      dictionary.length = 0;
      allowStartup();
      expect(await text).toBe('parakeet:cpu');
      expect(processes.map(p => p.runtime.backend)).toEqual(['cuda', 'cuda', 'cpu']);
      for (const process of processes.slice(1)) {
        expect(process.runtime.contextual).toBe(true);
        expect(process.received).toContainEqual(expect.objectContaining({ kind: 'transcribe', dictionary: ['Shuddhalekhan'] }));
      }
    } finally { await engine.shutdown(); }
  });

  it('starts no CPU retry when the recording is cancelled during GPU inference', async () => {
    const { engine, processes } = rig({ crashDecode: true });
    try {
      const recording = engine.forRecording();
      await engine.warmup();
      const abort = new AbortController();
      processes[0].once('decode', () => abort.abort());
      await expect(recording.transcribe({ ...request, signal: abort.signal })).rejects.toThrow();
      await Promise.resolve();
      expect(processes.map(p => p.runtime.backend)).toEqual(['cuda']);
      expect(engine.isBusy()).toBe(false);
    } finally { await engine.shutdown(); }
  });
});
