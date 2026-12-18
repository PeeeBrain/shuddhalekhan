import { afterAll, describe, expect, it } from 'bun:test';
import { access, mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { LOCAL_MODELS, LOCAL_FORMATTING_MODEL } from '../managed-local-catalog';
import { InstallCancelled, type ManagedLocalModelManifest } from '../managed-local-model';
import { mockConfigModule } from '../../test/config-mock';
import { installElectronMock } from '../../test/electron-mock';

installElectronMock();
// Model managers bind `fetch` when the registry is configured; tests swap the handler, never reach the network.
const realFetch = globalThis.fetch;
let fetchHandler: (url: string, init: RequestInit) => Promise<Response> = async () => { throw new Error('No network in tests.'); };
globalThis.fetch = ((url: string, init: RequestInit) => fetchHandler(url, init)) as typeof fetch;
afterAll(() => { globalThis.fetch = realFetch; });
mockConfigModule({ getConfig: () => ({ dictionary: [] }) });
// Main's orchestration tests initialize their own registry; this fixture owns a separate model root.
const { configureManagedLocal, deleteManagedLocalModel, getManagedLocalModelManager } = await import(`../managed-local?test=${Date.now()}`);

const root = await mkdtemp(join(tmpdir(), 'shuddhalekhan-managed-local-'));
afterAll(() => rm(root, { recursive: true, force: true }));

const directory = (part: ManagedLocalModelManifest) => join(root, `${part.id}-${part.version}`);
const installed = (part: ManagedLocalModelManifest) => access(directory(part)).then(() => true, () => false);
const [parakeet, granite] = LOCAL_MODELS;
const whisper = LOCAL_MODELS.find(model => model.key === 'whisper-tiny')!;
const place = async (part: ManagedLocalModelManifest) => {
  await mkdir(directory(part), { recursive: true });
  for (const file of part.requiredFiles) await writeFile(join(directory(part), file), '');
};

describe('Managed Local GPU setup', () => {
  it('deletes only GPU parts nothing else still uses', async () => {
    for (const part of new Set([parakeet.cpu, granite.cpu, ...parakeet.cuda, ...granite.cuda])) {
      await mkdir(directory(part), { recursive: true });
      for (const file of part.requiredFiles) await writeFile(join(directory(part), file), '');
    }
    configureManagedLocal({ root, onStateChanged: () => {} });
    const cpu = getManagedLocalModelManager({ model: 'parakeet', backend: 'cpu' });
    expect((await cpu.getState()).kind).toBe('ready');
    expect((await cpu.getInstallState()).kind).toBe('missing');
    const gpu = getManagedLocalModelManager({ model: 'parakeet', backend: 'cuda' });
    expect((await gpu.getState()).kind).toBe('ready');
    expect((await gpu.getInstallState()).kind).toBe('missing');
    await mkdir(directory(LOCAL_FORMATTING_MODEL), { recursive: true });
    for (const file of LOCAL_FORMATTING_MODEL.requiredFiles) await writeFile(join(directory(LOCAL_FORMATTING_MODEL), file), '');
    const state = async (model: 'parakeet' | 'granite') => (await getManagedLocalModelManager({ model, backend: 'cuda' }).getState()).kind;
    expect(await state('parakeet')).toBe('ready');

    await deleteManagedLocalModel({ model: 'parakeet', backend: 'cuda' });
    expect(await state('parakeet')).toBe('missing');
    expect(await state('granite')).toBe('ready');
    expect(await installed(parakeet.cpu)).toBe(true);
    expect(await installed(LOCAL_FORMATTING_MODEL)).toBe(true);
    expect(await installed(parakeet.cuda[0])).toBe(false);

    await deleteManagedLocalModel({ model: 'granite', backend: 'cuda' });
    expect(await installed(granite.cpu)).toBe(true);
    expect((await Promise.all(granite.cuda.slice(1).map(installed))).includes(true)).toBe(false);
    await deleteManagedLocalModel({ model: 'granite', backend: 'cpu' });
    expect(await installed(granite.cpu)).toBe(false);
    expect(await installed(LOCAL_FORMATTING_MODEL)).toBe(true);
    await deleteManagedLocalModel({ model: 'parakeet', backend: 'cpu' });
    expect(await installed(LOCAL_FORMATTING_MODEL)).toBe(false);
  });

  it('removes the shared transcribe.cpp GPU runtime when any one model deletes its GPU files', async () => {
    for (const part of new Set([parakeet.cpu, ...parakeet.cuda, granite.cpu, ...granite.cuda, whisper.cpu, LOCAL_FORMATTING_MODEL])) await place(part);
    configureManagedLocal({ root, onStateChanged: () => {} });
    const state = async (model: string) => (await getManagedLocalModelManager({ model, backend: 'cuda' }).getState()).kind;
    expect([await state('granite'), await state('whisper-tiny')]).toEqual(['ready', 'ready']);

    await deleteManagedLocalModel({ model: 'whisper-tiny', backend: 'cuda' });
    expect([await state('granite'), await state('whisper-tiny')]).toEqual(['missing', 'missing']);
    expect(await state('parakeet')).toBe('ready');
    expect(await installed(whisper.cpu)).toBe(true);
    expect(await installed(granite.cpu)).toBe(true);
    for (const part of new Set([...parakeet.cuda, granite.cpu, whisper.cpu, parakeet.cpu, LOCAL_FORMATTING_MODEL])) await rm(directory(part), { recursive: true, force: true });
  });

  it('removes GPU libraries left behind when the model file a GPU setup runs is deleted', async () => {
    // Only this model's GPU setup used the runtime, and deleting its CPU file breaks that setup.
    for (const part of whisper.cuda) await place(part);
    configureManagedLocal({ root, onStateChanged: () => {} });
    expect((await getManagedLocalModelManager({ model: 'whisper-tiny', backend: 'cuda' }).getState()).kind).toBe('ready');

    await deleteManagedLocalModel({ model: 'whisper-tiny', backend: 'cpu' });
    expect((await Promise.all(whisper.cuda.map(installed))).includes(true)).toBe(false);
  });

  it('keeps GPU libraries a GPU setup installed before formatting existed still uses', async () => {
    for (const part of new Set([...whisper.cuda, ...granite.cuda])) await place(part);
    configureManagedLocal({ root, onStateChanged: () => {} });
    const granitePart = getManagedLocalModelManager({ model: 'granite', backend: 'cuda' });
    expect((await granitePart.getState()).kind).toBe('ready');

    await deleteManagedLocalModel({ model: 'whisper-tiny', backend: 'cpu' });
    expect((await granitePart.getState()).kind).toBe('ready');
    for (const part of granite.cuda) await rm(directory(part), { recursive: true, force: true });
  });

  it('keeps GPU libraries another GPU setup is still installing when a model file is deleted', async () => {
    for (const part of whisper.cuda) await place(part);
    let requests = 0;
    fetchHandler = async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        requests++;
        controller.enqueue(new Uint8Array(8));
        init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
      },
    }));
    try {
      configureManagedLocal({ root, onStateChanged: () => {} });
      const gpu = getManagedLocalModelManager({ model: 'granite', backend: 'cuda' });
      const outcome = gpu.install().then(() => null, (error: unknown) => error);
      while (requests === 0) await new Promise(resolve => setTimeout(resolve, 5));

      await deleteManagedLocalModel({ model: 'whisper-tiny', backend: 'cpu' });
      const runtime = whisper.cuda.filter(part => part !== whisper.cpu);
      expect((await Promise.all(runtime.map(installed))).includes(false)).toBe(false);
      await gpu.cancel();
      expect(await outcome).toBeInstanceOf(InstallCancelled);
      for (const part of runtime) await rm(directory(part), { recursive: true, force: true });
    } finally { fetchHandler = async () => { throw new Error('No network in tests.'); }; }
  }, 5000);

  it('cancels a catalogue download right away instead of waiting for it to finish', async () => {
    let started!: () => void;
    const streaming = new Promise<void>((resolve) => { started = resolve; });
    // One chunk, then the server stalls until the request is aborted.
    fetchHandler = async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(8));
        started();
        init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
      },
    }));
    try {
      configureManagedLocal({ root, onStateChanged: () => {} });
      const target = getManagedLocalModelManager({ model: 'whisper-tiny', backend: 'cpu' });
      const outcome = target.install().then(() => null, (error: unknown) => error);
      await streaming;
      await target.cancel();
      expect(await outcome).toBeInstanceOf(InstallCancelled);
      expect((await target.getInstallState()).kind).toBe('missing');
    } finally { fetchHandler = async () => { throw new Error('No network in tests.'); }; }
  }, 5000);

  it('stops a shared download when every install waiting for it is cancelled', async () => {
    let requests = 0;
    fetchHandler = async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        requests++;
        controller.enqueue(new Uint8Array(8));
        init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
      },
    }));
    try {
      // The GPU setup starts with the same model file the CPU setup is downloading.
      const cpu = getManagedLocalModelManager({ model: 'whisper-tiny', backend: 'cpu' });
      const gpu = getManagedLocalModelManager({ model: 'whisper-tiny', backend: 'cuda' });
      const outcomes = [cpu.install(), gpu.install()].map(install => install.then(() => null, (error: unknown) => error));
      while (requests === 0) await new Promise(resolve => setTimeout(resolve, 5));
      // The CPU install keeps the shared file downloading, but the cancelled GPU setup must stop showing progress.
      await gpu.cancel();
      expect((await gpu.getInstallState()).kind).toBe('missing');
      await cpu.cancel();
      const [cpuOutcome, gpuOutcome] = await Promise.all(outcomes);
      expect(cpuOutcome).toBeInstanceOf(InstallCancelled);
      expect(gpuOutcome).toBeInstanceOf(InstallCancelled);
    } finally { fetchHandler = async () => { throw new Error('No network in tests.'); }; }
  }, 5000);
});
