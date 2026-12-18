import { managedLocalSupportsDictionary } from './managed-local-selection';
import { localModelInfo } from './local-models';
import { hasControlCharacters as hasDictionaryControlCharacters } from '@shuddhalekhan/shared/validation';
export { hasDictionaryControlCharacters };
import type { AppConfig, TranscriptionSettingsPatch } from '../types/ipc';
import { getTranscriptionTransportCapabilities } from './dictation-runtime';
import { SARVAM_LANGUAGES, sarvamLanguageCode, sarvamRequestMode } from '@shuddhalekhan/shared/sarvam';
import { TRANSCRIPT_SCRIPTS, type TranscriptScript } from '@shuddhalekhan/shared/romanize';

type FeatureConfig = Pick<AppConfig, 'transcription' | 'managedLocal' | 'task' | 'script'>;



export function resolveTranscriptionFeatures(config: FeatureConfig) {
  const provider = config.transcription.activeProvider;
  const providers = config.transcription.providers;
  // A local model transcribes the languages it was trained on; one language needs no choice.
  const local = provider === 'managed-local' ? localModelInfo(config.managedLocal.model) : undefined;
  const language: { kind: 'fixed'; value: string } | { kind: 'select'; codes: readonly string[] | null } =
    provider === 'managed-local'
      ? local && local.languages.length > 1 ? { kind: 'select', codes: local.languages } : { kind: 'fixed', value: local?.languages[0] ?? 'en' }
      : { kind: 'select', codes: provider === 'sarvam' ? SARVAM_LANGUAGES.map(item => item.value) : null };
  let translation = false;
  let automaticLanguageDetection = provider === 'managed-local' ? local?.detectsLanguage === true : true;
  let dictionaryHints = true;
  let dictionaryMaxTerms: number | null = null;
  let dictionaryMaxTermLength: number | null = null;
  switch (provider) {
    case 'managed-local':
      dictionaryHints = managedLocalSupportsDictionary(config.managedLocal.model);
      dictionaryMaxTerms = 64;
      dictionaryMaxTermLength = 128;
      break;
    case 'local-whisper-cpp':
      translation = true;
      break;
    case 'openai': {
      const model = providers.openai.model.trim();
      translation = model === 'whisper-1';
      dictionaryHints = model === 'whisper-1' || /^(?:gpt-4o(?:-mini)?-transcribe|gpt-transcribe)(?:-\d{4}-\d{2}-\d{2})?$/.test(model);
      break;
    }
    case 'sarvam':
      translation = true;
      dictionaryHints = providers.sarvam.model === 'saaras:v4';
      dictionaryMaxTerms = 50;
      dictionaryMaxTermLength = 64;
      break;
    case 'google-cloud-speech-v2':
      automaticLanguageDetection = false;
      break;
    case 'nvidia-speech-nim':
      translation = providers.nvidiaSpeechNim.supportsTranslation;
      automaticLanguageDetection = providers.nvidiaSpeechNim.supportsAutomaticLanguageDetection;
      dictionaryHints = providers.nvidiaSpeechNim.supportsDictionaryHints;
      break;
    case 'custom-open-ai-compatible':
      // Missing declarations preserve the contract of previously saved custom endpoints.
      translation = providers.customOpenAiCompatible.supportsTranslation ?? true;
      automaticLanguageDetection = providers.customOpenAiCompatible.supportsAutomaticLanguageDetection ?? true;
      dictionaryHints = providers.customOpenAiCompatible.supportsDictionaryHints ?? true;
      break;
    case 'whisper-live-kit':
      dictionaryHints = false;
      break;
    case 'azure-speech':
      break;
  }
  // Only Sarvam writes code-mixed text; every other provider's Devanagari is romanized after recognition.
  const scripts: readonly TranscriptScript[] = provider === 'sarvam'
    ? TRANSCRIPT_SCRIPTS : TRANSCRIPT_SCRIPTS.filter(script => script !== 'codemix');
  return {
    ...getTranscriptionTransportCapabilities(provider),
    translation, automaticLanguageDetection, dictionaryHints, language,
    cleanup: !(provider === 'sarvam'
      && sarvamRequestMode({ mode: providers.sarvam.mode, task: config.task, script: config.script }) === 'verbatim'),
    scripts,
    dictionaryMaxTerms, dictionaryMaxTermLength,
  };
}

/** Only active recognition options cross the provider boundary; saved vocabulary remains intact. */
export function resolveRecognitionSettings(config: AppConfig) {
  const features = resolveTranscriptionFeatures(config);
  const incompatibleLocalVocabulary = config.transcription.activeProvider === 'managed-local'
    && getTranscriptionDictionaryError(config) !== null;
  return {
    language: features.language.kind === 'fixed' ? features.language.value : config.language,
    task: config.task,
    // Translation writes English, so there is no Devanagari to convert.
    script: config.task === 'translate' ? 'native' : features.scripts.includes(config.script) ? config.script : 'roman',
    dictionary: features.dictionaryHints && !incompatibleLocalVocabulary ? [...new Set(config.dictionary)] : [],
    removeFillerWords: features.cleanup && config.removeFillerWords,
  };
}

/** Normalize dependent choices only for an explicit settings transition, never on startup. */
export function normalizeTranscriptionTransition(config: AppConfig, patch: TranscriptionSettingsPatch): AppConfig {
  const next = { ...config, ...patch };
  const features = resolveTranscriptionFeatures(next);
  if (!features.translation) next.task = 'transcribe';
  if (!features.scripts.includes(next.script)) next.script = 'roman';
  // A fixed language is applied at recognition time; keep the saved preference for engines that accept a choice.
  if (features.language.kind === 'select') {
    const { codes } = features.language;
    if (next.transcription.activeProvider === 'sarvam' && !sarvamLanguageCode(next.language)) next.language = 'auto';
    else if (codes && next.transcription.activeProvider === 'managed-local' && !codes.includes(next.language)
      && !(next.language === 'auto' && features.automaticLanguageDetection)) {
      // Keep a regional choice (Sarvam's hi-IN) as its language when the model lists it.
      const base = next.language.split('-')[0];
      next.language = codes.includes(base) ? base : features.automaticLanguageDetection ? 'auto' : codes.includes('en') ? 'en' : codes[0];
    } else if (!features.automaticLanguageDetection && next.language === 'auto') next.language = 'en';
  }
  return next;
}

export function getTranscriptionDictionaryError(config: FeatureConfig & Pick<AppConfig, 'dictionary'>): string | null {
  const features = resolveTranscriptionFeatures(config);
  if (!features.dictionaryHints) return null;
  if (features.dictionaryMaxTerms !== null && new Set(config.dictionary).size > features.dictionaryMaxTerms) {
    return `This model supports at most ${features.dictionaryMaxTerms} distinct dictionary terms.`;
  }
  const maxLength = features.dictionaryMaxTermLength;
  if (maxLength !== null && config.dictionary.some(term => [...term].length > maxLength)) {
    return `Dictionary terms must be ${maxLength} characters or fewer for this model.`;
  }
  if (config.dictionary.some(term => !term.trim() || hasDictionaryControlCharacters(term))) {
    return 'Dictionary terms must contain text without control characters.';
  }
  if (config.transcription.activeProvider === 'managed-local' && config.dictionary.some(term => /[/:]/u.test(term))) {
    return 'Local vocabulary terms cannot contain slashes or colons.';
  }
  return null;
}
