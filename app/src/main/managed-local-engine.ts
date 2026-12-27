import { managedLocalDevice, managedLocalSupportsDictionary } from '../shared/managed-local-selection';
import { localModelInfo } from '../shared/local-models';
import type { LocalEngine } from './managed-local-catalog';
import type { ManagedLocalModelSnapshot, ManagedLocalSelection, ManagedLocalTarget } from '../types/ipc';
import { TranscriptionFailure, type PieceSession, type RecognitionSettings, type Transcriber, type TranscriptionRequest } from './transcription';
import { createPieceSession } from './managed-local-pieces';
import { createManagedLocalTranscriber, isGpuOutOfMemory } from './managed-local-runtime';
import type { GpuFailureRecord } from './managed-local-gpu-failures';

export interface LocalRuntime {
  model: ManagedLocalSelection['model'];
  engine: LocalEngine;
  backend: ManagedLocalTarget['backend'];
  modelPath: string;
  contextual?: boolean;
  formattingPath?: string;
  /** GPU only: the native library directory first, then the CUDA library directories. */
  libraryPaths?: string[];
}

type Worker = ReturnType<typeof createManagedLocalTranscriber>;
/** Pieces run only on the CPU Parakeet build they were measured on; a recording on anything else decodes once. */
class PiecesUnsupported extends Error {}
type RuntimeStatus = ManagedLocalModelSnapshot['runtime'];
type EngineSettings = { selection: ManagedLocalSelection; numThreads: number; revision: number; contextual: boolean };
type RuntimePlan = { settings: EngineSettings; candidates: LocalRuntime[] | null };

/** Keeps one local worker warm across recordings and decodes each completed recording once, with its pinned settings. */
export function createManagedLocalEngine({
  getSettings,
  getCandidates,
  createWorker,
  onStatus,
  gpuFailures,
}: {
  getSettings: () => EngineSettings;
  getCandidates: (selection: ManagedLocalSelection) => Promise<LocalRuntime[]>;
  createWorker: (runtime: LocalRuntime, numThreads: number) => Worker;
  onStatus: (status: RuntimeStatus, settings: EngineSettings) => void;
  gpuFailures: GpuFailureRecord;
}) {
  let current: { key: string; worker: Worker; runtime: LocalRuntime; settings: EngineSettings; candidates: LocalRuntime[] } | null = null;
  let selecting: Promise<void> | null = null;
  let leases = 0;
  const drained: (() => void)[] = [];
  let generation = 0;
  let loadingWorker: Worker | null = null;
  let transcribing = 0;

  const key = () => JSON.stringify(getSettings());
  const release = () => {
    leases--;
    if (!leases) {
      drained.splice(0).forEach(resolve => resolve());
    }
  };
  // `entered` is the generation the caller began in: a shutdown while it waits ends it instead of loading a worker.
  const ensure = async (pinned?: RuntimePlan, entered = generation): Promise<NonNullable<typeof current>> => {
    if (selecting) await selecting;
    if (entered !== generation) throw new Error('Local speech recognition stopped.');
    const settings = structuredClone(pinned?.settings ?? getSettings());
    const desiredKey = JSON.stringify(settings);
    if (current?.key === desiredKey && (!pinned?.candidates || pinned.candidates.some(candidate =>
      candidate.backend === current?.runtime.backend && candidate.modelPath === current.runtime.modelPath))) return current;
    if (leases) {
      await new Promise<void>(resolve => drained.push(resolve));
      return ensure(pinned, entered);
    }
    const token = generation;
    selecting = (async () => {
      await current?.worker.shutdown();
      current = null;
      onStatus({ status: 'loading', backend: null, message: 'Starting local speech recognition…' }, settings);
      let failure = '';
      try {
        const { model } = settings.selection;
        const candidates = pinned?.candidates ?? await getCandidates(settings.selection);
        // Auto skips a GPU that failed before; an explicit GPU choice always tries it.
        const gpuFailed = managedLocalDevice(settings.selection, model) === 'auto'
          && candidates.some(candidate => candidate.backend === 'cuda') && await gpuFailures.has(model);
        for (const runtime of candidates) {
          if (token !== generation) throw new Error('Local speech recognition stopped.');
          if (runtime.backend === 'cuda' && gpuFailed) continue;
          const worker = createWorker(settings.contextual ? { ...runtime, contextual: true } : runtime, settings.numThreads);
          loadingWorker = worker;
          try {
            await worker.warmup();
            if (token !== generation) throw new Error('Local speech recognition stopped.');
            current = { key: desiredKey, worker, runtime, settings, candidates };
            if (runtime.backend === 'cuda') void gpuFailures.forget(model);
            onStatus({ status: 'ready', backend: runtime.backend,
              // Only the GPU fallback needs words; the status tag already names the processor.
              message: runtime.backend === 'cpu' && (failure || gpuFailed)
                ? 'The GPU could not start. Select NVIDIA GPU to retry.' : '' }, settings);
            return;
          } catch (error) {
            await worker.shutdown();
            if (token !== generation) throw error;
            failure = error instanceof Error ? error.message : 'Local speech recognition could not start.';
            if (runtime.backend === 'cuda' && !isGpuOutOfMemory(failure)) await gpuFailures.record(model, failure);
          } finally {
            if (loadingWorker === worker) loadingWorker = null;
          }
        }
        throw new TranscriptionFailure('model', failure || 'Install the selected local speech model in Settings.');
      } catch (error) {
        if (token === generation) onStatus({ status: 'error', backend: null,
          message: error instanceof Error ? error.message : 'Local speech recognition could not start.' }, settings);
        throw error;
      }
    })();
    try { await selecting; } finally { selecting = null; }
    if (!current) throw new Error('Local speech recognition is unavailable.');
    if (!pinned && key() !== desiredKey) return ensure();
    return current;
  };

  const acquire = async (pinned: RuntimePlan) => {
    const selected = await ensure(pinned);
    leases++;
    let released = false;
    return { ...selected, release() { if (!released) { released = true; release(); } } };
  };
  const failed = async (selected: NonNullable<typeof current>, error: unknown) => {
    const reason = error instanceof Error ? error.message : 'GPU inference failed.';
    if (selected.runtime.backend === 'cuda' && !isGpuOutOfMemory(reason)) void gpuFailures.record(selected.runtime.model, reason);
    if (current === selected || current?.worker === selected.worker) current = null;
    await selected.worker.shutdown();
    onStatus({ status: 'error', backend: null,
      message: selected.runtime.backend === 'cuda'
        ? 'GPU inference failed. Auto will retry the completed recording on CPU; dedicated GPU requires GPU setup repair.'
        : 'Local CPU inference failed. Retry Dictation to restart it.' }, selected.settings);
  };

  /**
   * One piece decode on the pinned worker, counted as transcribing. A failed piece restarts the worker like a
   * failed recording does; the recording then decodes whole after stop.
   */
  const pinnedPiece = async <T>(settings: EngineSettings, signal: AbortSignal, decode: (worker: Worker) => Promise<T>): Promise<T> => {
    transcribing++;
    const operationGeneration = generation;
    const stopped = () => operationGeneration !== generation || signal.aborted;
    try {
      const selected = await acquire({ settings, candidates: null });
      try {
        if (stopped()) throw new TranscriptionFailure('model', 'Local speech recognition stopped.');
        if (selected.runtime.backend !== 'cpu' || selected.runtime.engine !== 'sherpa') throw new PiecesUnsupported();
        return await decode(selected.worker);
      } catch (error) {
        if (!stopped() && !(error instanceof PiecesUnsupported)) await failed(selected, error);
        throw error;
      } finally { selected.release(); }
    } finally { transcribing--; }
  };

  const transcribePinned = async (request: TranscriptionRequest, settings: EngineSettings) => {
    transcribing++;
    const operationGeneration = generation;
    // Cancellation and shutdown end this recording: no fallback worker is started for it afterwards.
    const stopped = () => operationGeneration !== generation || request.signal?.aborted === true;
    try {
      const selected = await acquire({ settings, candidates: null });
      try {
        if (stopped()) throw new TranscriptionFailure('model', 'Local speech recognition stopped.');
        return await selected.worker.transcribe(request);
      }
      catch (error) {
        if (stopped()) throw error;
        await failed(selected, error);
        selected.release();
        if (selected.runtime.backend !== 'cuda'
          || managedLocalDevice(selected.settings.selection, selected.runtime.model) !== 'auto' || stopped()) throw error;
        const fallback = await acquire({ settings: selected.settings,
          candidates: selected.candidates.filter(candidate => candidate.backend === 'cpu') });
        try {
          if (stopped()) throw error;
          return await fallback.worker.transcribe(request);
        } finally { fallback.release(); }
      } finally { selected.release(); }
    } finally { transcribing--; }
  };

  const engine = {
    isBusy: () => transcribing > 0 || leases > 0,
    async warmup() {
      // Never wait on or replace a worker that is decoding a recording.
      if (transcribing || leases) return;
      await ensure();
    },
    /**
     * Pins the model, device policy, threads and model revision when a recording begins and starts loading
     * them; Settings edits apply to the next recording. Stop decodes the whole recording once.
     */
    forRecording(): Transcriber {
      const settings = structuredClone(getSettings());
      if (!transcribing && !leases) void ensure({ settings, candidates: null }).catch(error => console.warn('Managed Local warmup failed:', error));
      return {
        id: 'managed-local',
        capabilities: { maxDurationSeconds: localModelInfo(settings.selection.model)?.maxSeconds ?? null },
        transcribe(request) {
          const recognition = structuredClone(request.recognition);
          return transcribePinned({ ...request, recognition }, { ...settings,
            contextual: managedLocalSupportsDictionary(settings.selection.model) && recognition.dictionary.length > 0 });
        },
        /** Parakeet, English or auto, transcribe, without a dictionary: the configuration the windows were measured on. */
        startPieces(recognition: RecognitionSettings, headOf: (pcm: Int16Array) => number): PieceSession | null {
          if (settings.selection.model !== 'parakeet' || recognition.dictionary.length > 0 || recognition.task !== 'transcribe') return null;
          const pinned = structuredClone(recognition);
          return createPieceSession({
            window: (wav, keep, signal) => pinnedPiece(settings, signal,
              worker => worker.transcribeWindow({ audio: wav, recognition: pinned, signal }, { keep })),
            last: (wav, keep, prefix, signal) => pinnedPiece(settings, signal,
              worker => worker.transcribe({ audio: wav, recognition: pinned, signal }, { keep, prefix })),
          }, headOf);
        },
      };
    },
    async shutdown() {
      generation++;
      await loadingWorker?.shutdown();
      await current?.worker.shutdown();
      current = null;
      onStatus({ status: 'idle', backend: null, message: 'Local speech recognition is stopped.' }, getSettings());
    },
  };
  return engine;
}
