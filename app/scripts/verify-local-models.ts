// Explicit native integration check; not part of default bun test. Run the bundled script with Electron.
import { app } from 'electron';
import { parseArgs } from 'util';
import { readFile, writeFile } from 'fs/promises';
import { resolve } from 'path';
import { createManagedLocalModelManager } from '../src/main/managed-local-model';
import { LOCAL_MODELS, LOCAL_FORMATTING_MODEL } from '../src/main/managed-local-catalog';
import { createManagedLocalTranscriber } from '../src/main/managed-local-runtime';
import { startLocalRuntimeProcess } from '../src/main/managed-local-process';
import type { LocalRuntime } from '../src/main/managed-local-engine';

// Downloads every pinned upstream part into --root (reused across runs), then transcribes on each model/backend.
// --audio is English speech; --marathi-audio and --hindi-audio feed IndicConformer, which must answer in Devanagari.
// --cpu-only skips the CUDA backends on machines without a working NVIDIA setup.
const { values } = parseArgs({ args: process.argv.slice(2), options: {
  root: { type: 'string' }, audio: { type: 'string' }, 'marathi-audio': { type: 'string' }, 'hindi-audio': { type: 'string' },
  out: { type: 'string' }, 'cpu-only': { type: 'boolean' },
} });
if (!values.root || !values.audio || !values['marathi-audio'] || !values['hindi-audio'] || !values.out) {
  throw new Error('Provide --root --audio --marathi-audio --hindi-audio --out.');
}
const root = resolve(values.root);
const audioPath = resolve(values.audio);
const speech = { English: ['en', audioPath], Marathi: ['mr', resolve(values['marathi-audio'])], Hindi: ['hi', resolve(values['hindi-audio'])] } as const;
const outputPath = resolve(values.out);
const workers: ReturnType<typeof createManagedLocalTranscriber>[] = [];

void app.whenReady().then(async () => {
  const results = [];
  try {
    for (const model of LOCAL_MODELS) {
      const [language, path] = speech[model.languages[0] as keyof typeof speech];
      const audio = new Uint8Array(await readFile(path));
      for (const backend of model.cuda && !values['cpu-only'] ? ['cpu', 'cuda'] as const : ['cpu'] as const) {
        const paths: string[] = [];
        const formatting = model.languages.includes('English') ? [LOCAL_FORMATTING_MODEL] : [];
        for (const manifest of [...(backend === 'cpu' ? [model.cpu] : model.cuda ?? []), ...formatting]) {
          const manager = createManagedLocalModelManager({ root, manifest });
          if ((await manager.getState()).kind !== 'ready') await manager.install();
          const state = await manager.getState();
          if (state.kind !== 'ready') throw new Error(`${manifest.id} did not become ready.`);
          paths.push(state.path);
        }
        const formattingPath = formatting.length ? paths.pop() : undefined;
        const [modelPath, ...libraryPaths] = paths;
        const runtime: LocalRuntime = { model: model.key, backend, modelPath, formattingPath,
          ...(backend === 'cuda' ? { libraryPaths } : {}) };
        const worker = createManagedLocalTranscriber({ getModelPath: async () => modelPath, runtime,
          startProcess: () => startLocalRuntimeProcess(runtime) });
        workers.push(worker);
        const request = { audio, recognition: { language, task: 'transcribe' as const,
          script: 'native' as const, dictionary: [], removeFillerWords: false } };
        await worker.warmup();
        const text = await worker.transcribe(request);
        if (!(language === 'en' ? /[a-z]/i : /(?=\p{L})\p{Script=Devanagari}/u).test(text)) throw new Error(`${model.key}/${backend} returned no ${language} text.`);
        results.push({ model: model.key, backend, text, verified: true });
        await worker.shutdown();
      }
    }
    await writeFile(outputPath, JSON.stringify({ audioPath, entryPath: process.argv[1], electronVersion: process.versions.electron, results }, null, 2));
    console.log(JSON.stringify(results));
    app.exit(0);
  } catch (error) {
    console.error(error);
    await Promise.all(workers.map(worker => worker.shutdown()));
    app.exit(1);
  }
});
