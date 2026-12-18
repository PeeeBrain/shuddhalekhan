import { join } from 'path';
import { createRequire } from 'module';
import type { LocalRecognizer } from './managed-local-decode';
import { managedLocalRecognizerConfig } from './managed-local-model';
import type { LocalRuntime } from './managed-local-engine';
import { localVocabularySchema } from './managed-local-vocabulary';
import { writeFileSync } from 'fs';
import { formatLocalText } from './managed-local-formatting';

export async function createLocalRecognizer(runtime: LocalRuntime, numThreads: number): Promise<LocalRecognizer> {
  const format = () => {
    if (!runtime.formattingPath) return undefined;
    const require = createRequire(join(__dirname, 'local-stt.cjs'));
    const sherpa: typeof import('sherpa-onnx-node') = require('sherpa-onnx-node');
    const options = join(runtime.formattingPath, 'ort-session.cfg');
    writeFileSync(options, 'EnableCpuMemArena=0\nSessionConfig.session.intra_op.allow_spinning=0\nSessionConfig.session.inter_op.allow_spinning=0');
    const punctuation = new sherpa.OnlinePunctuation({ model: {
      cnnBilstm: join(runtime.formattingPath, 'model.int8.onnx'), bpeVocab: join(runtime.formattingPath, 'bpe.vocab'),
      numThreads: 1, provider: `cpu:${options}`,
    } });
    return (text: string, dictionary: readonly string[]) => formatLocalText(text, value => punctuation.addPunct(value), dictionary);
  };
  if (runtime.engine === 'sherpa') {
    // Import only after the worker's DLL search path has been set, never in Electron main.
    const require = createRequire(join(__dirname, 'local-stt.cjs'));
    if (runtime.backend === 'cuda') {
      // Windows and glibc bind an import to an already loaded module of the same name (soname on Linux), so
      // loading sherpa-onnx's CUDA build first makes the app's own addon use it instead of the CPU build beside it.
      const koffi: typeof import('koffi') = require('koffi');
      const directory = libraryDirectory(runtime);
      const [onnxruntime, sherpaApi] = process.platform === 'win32'
        ? ['onnxruntime.dll', 'sherpa-onnx-c-api.dll'] : ['libonnxruntime.so', 'libsherpa-onnx-c-api.so'];
      koffi.load(join(directory, onnxruntime));
      koffi.load(join(directory, sherpaApi));
    }
    const sherpa: typeof import('sherpa-onnx-node') = require('sherpa-onnx-node');
    const recognizer = await sherpa.OfflineRecognizer.createAsync(
      managedLocalRecognizerConfig(runtime.modelPath, numThreads, runtime.backend, runtime.contextual));
    return {
      format: format(),
      createStream(dictionary) {
        if (dictionary?.length && !runtime.contextual) throw new Error('Restart local speech recognition to enable vocabulary.');
        return recognizer.createStream(dictionary?.length ? localVocabularySchema.parse(dictionary).join('/') : undefined);
      },
      decodeAsync: stream => recognizer.decodeAsync(stream),
    };
  }
  const library = process.platform === 'win32' ? 'transcribe.dll'
    : process.platform === 'darwin' ? 'libtranscribe.dylib' : 'libtranscribe.so';
  if (runtime.backend === 'cuda') {
    process.env.TRANSCRIBE_LIBRARY = join(libraryDirectory(runtime), library);
  } else {
    // Ignore inherited developer overrides; CPU preference must not load a CUDA provider.
    delete process.env.TRANSCRIBE_LIBRARY;
  }
  const native = await import('transcribe-cpp');
  if (runtime.backend === 'cpu') {
    // FFI uses the OS loader, which cannot read DLLs through Electron's virtual ASAR paths.
    const directory = native.artifactDir().replace(/\.asar([\\/])/, '.asar.unpacked$1');
    process.env.TRANSCRIBE_LIBRARY = join(directory, library);
  }
  native.setLogHandler(null);
  await native.initialize();
  const device = (await native.getAvailableBackendsAsync()).find(item =>
    item.kind === runtime.backend && (runtime.backend === 'cpu' || item.deviceType === 'gpu'));
  if (!device) throw new Error('No compatible dedicated NVIDIA CUDA device was found. Choose CPU or install a current NVIDIA driver.');
  const model = await native.TranscribeModel.load(join(runtime.modelPath, 'model.gguf'), { backend: runtime.backend, device });
  if (model.device.kind !== runtime.backend) throw new Error('The requested inference backend was not selected.');
  const session = model.createSession({ nThreads: numThreads });
  // A hint the model cannot take (Auto-detect, or a single-language model) is left out so the model decides.
  // Settings stores ISO base codes; some models name regional ones (Nemotron's hi-IN).
  const nativeLanguage = (code: string) => model.capabilities.languages.find(item => item === code)
    ?? model.capabilities.languages.find(item => item.split('-')[0] === code.split('-')[0]);
  return {
    format: format(),
    createStream(_dictionary, language) {
      let samples: Float32Array = new Float32Array();
      return { language: language ? nativeLanguage(language) : undefined,
        get samples() { return samples; }, acceptWaveform(wave: { samples: Float32Array; sampleRate: number }) {
          if (wave.sampleRate !== 16_000) throw new Error('Local speech recognition requires 16 kHz audio.');
          samples = wave.samples;
        } };
    },
    async decodeAsync(stream) {
      if (!('samples' in stream) || !(stream.samples instanceof Float32Array)) throw new Error('Invalid local audio stream.');
      const language = 'language' in stream && typeof stream.language === 'string' ? stream.language : undefined;
      const result = await session.run(stream.samples, { timestamps: 'none', ...language ? { language } : {} });
      if (result.aborted || result.truncated) throw new Error('Local transcription was interrupted or truncated.');
      return { text: result.text, tokens: [], timestamps: [], durations: [], ys_log_probs: [] };
    },
  };
}

function libraryDirectory(runtime: LocalRuntime): string {
  const [directory] = runtime.libraryPaths ?? [];
  if (!directory) throw new Error('Install GPU acceleration files in Settings.');
  return directory;
}
