// Regenerates src/shared/local-model-catalog.json from the pinned @handy-computer/models package.
// `bun scripts/sync-local-models.ts --check` (run by lint) fails when the committed file is stale.
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { accuracyGrade, canonicalLanguage, catalog, compareEngineVersions, languageIdentity, modelFile } from '@handy-computer/models';
import manifest from '../package.json' with { type: 'json' };

const engine = manifest.dependencies['transcribe-cpp'];
const source = JSON.parse(readFileSync(join(import.meta.dir, '../../node_modules/@handy-computer/models/package.json'), 'utf8')).version;
if (source !== manifest.devDependencies['@handy-computer/models']) throw new Error('Install the pinned @handy-computer/models version first.');
const data = catalog.data;
if (data.schema !== 2) throw new Error('Unsupported @handy-computer/models catalog schema.');

/** Same weights the app already ships through its built-in Parakeet (sherpa-onnx) and Granite (Q4) entries. */
const BUILT_IN = new Set(['parakeet-unified-en-0.6b', 'granite-speech-5.0-470m-turboctc']);
/** Output carries speaker turns, not plain dictation text. */
const DIARIZING = new Set(['MOSS-Transcribe-Diarize', 'multitalker-parakeet-streaming-0.6b-v1']);
const sentence = (text: string) => /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;
// Handy labels these weights MIT; Moonshine lists them under its Community License at https://huggingface.co/moonshine-ai/moonshine-models.
const COMMUNITY_LICENSED_MOONSHINE = /^moonshine-(?:(?:base|tiny)-(?:ar|ja|ko|uk|vi|zh)|base-es)$/;

const OPEN_LICENCES = new Set(['apache-2.0', 'mit', 'cc-by-4.0', 'cc-by-sa-4.0']);
/** Handy labels these `other`; each was read and allows commercial use with attribution. */
const REVIEWED_OTHER_LICENCES = new Set([
  'nemotron-3.5-asr-streaming-0.6b', 'nemotron-speech-streaming-en-0.6b', // NVIDIA Open Model License
  'Fun-ASR-Nano-2512', 'Fun-ASR-MLT-Nano-2512', 'SenseVoiceSmall', // FunASR Model License
]);

const models = data.models.flatMap((model) => {
  const results = data.results[model.id];
  if (model.role !== 'asr' || BUILT_IN.has(model.id) || DIARIZING.has(model.id)
    || !(OPEN_LICENCES.has(model.license) || model.license === 'other' && REVIEWED_OTHER_LICENCES.has(model.id))
    || COMMUNITY_LICENSED_MOONSHINE.test(model.id)
    // Models the bundled transcribe.cpp cannot load, and models never benchmarked (no speed to show).
    || compareEngineVersions(model.minEngine ?? data.transcribeCpp, engine) > 0
    || !results?.performance.cpu) return [];
  const file = modelFile(model);
  if (!/^[\w.-]+\.gguf$/.test(file.filename) || !/^[\w.-]+\/[\w.-]+$/.test(model.repository)
    || !/^[a-f0-9]{40}$/.test(model.revision) || !/^[a-f0-9]{64}$/.test(file.sha256)
    || !Number.isSafeInteger(file.size) || file.size <= 0 || !model.languages.length) {
    throw new Error(`Invalid catalog metadata: ${model.id}`);
  }
  const languages = [...new Set(model.languages.map(canonicalLanguage))];
  return [{
    key: model.id,
    name: model.name,
    description: sentence(model.description || `${model.name} speech recognition`),
    languages,
    detectsLanguage: model.capabilities.languageDetection,
    revision: model.revision,
    url: `https://huggingface.co/${model.repository}/resolve/${model.revision}/${file.filename}`,
    sha256: file.sha256,
    bytes: file.size,
    curated: model.curated === true,
    /** Longest recording the model can take whole; null when the runtime windows longer audio itself. */
    maxSeconds: model.longFormStrategy === 'hard-cap' && model.maxAudioSeconds ? Math.floor(model.maxAudioSeconds) : null,
    /** [letter grade, word error percent] on Handy's benchmark, per language that was measured. */
    accuracy: Object.fromEntries(languages.flatMap((language) => {
      const cell = results.accuracy[languageIdentity(language)];
      return cell ? [[language, [accuracyGrade(cell.error).label, cell.error]]] : [];
    })),
    /** Seconds to transcribe 30 s of speech on Handy's benchmark machine. */
    secondsPer30s: {
      cpu: Math.round(300 / results.performance.cpu) / 10,
      gpu: results.performance.accelerated ? Math.round(300 / results.performance.accelerated) / 10 : null,
    },
  }];
});

/** Accuracy for the built-in entries, which run the same weights through the app's own runtimes. */
const builtInAccuracy = Object.fromEntries([...BUILT_IN].map((id) => {
  const error = data.results[id]?.accuracy.en?.error;
  if (error === undefined) throw new Error(`Missing English accuracy for ${id}`);
  return [id, [accuracyGrade(error).label, error]];
}));
// Named here because Electron's ICU leaves some codes (Bashkir, Tibetan) unnamed.
const names = new Intl.DisplayNames(['en'], { type: 'language' });
const languageNames = Object.fromEntries([...new Set(models.flatMap(model => model.languages))].sort().map((code) => {
  const name = names.of(code);
  if (!name || name === code) throw new Error(`No English name for language ${code}`);
  return [code, name];
}));
// One model per line keeps diffs readable without spending most of the file on indentation.
const output = `{"source":${JSON.stringify(`@handy-computer/models@${source}`)},"engine":${JSON.stringify(`transcribe-cpp@${engine}`)},
"builtInAccuracy":${JSON.stringify(builtInAccuracy)},
"languageNames":${JSON.stringify(languageNames)},
"models":[
${models.map(model => JSON.stringify(model)).join(',\n')}
]}
`;
const target = join(import.meta.dir, '../src/shared/local-model-catalog.json');
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== output) throw new Error('Local model catalog is stale; run bun scripts/sync-local-models.ts in app/.');
} else {
  writeFileSync(target, output);
  console.log(`Wrote ${models.length} models from @handy-computer/models@${source}.`);
}
