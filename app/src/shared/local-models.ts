import catalogueJson from './local-model-catalog.json';

type Grade = [grade: string, errorPercent: number];
/** A catalogue model the bundled transcribe.cpp runs from one pinned GGUF file; written by scripts/sync-local-models.ts. */
export interface CatalogueLocalModel {
  key: string;
  name: string;
  description: string;
  languages: string[];
  detectsLanguage: boolean;
  revision: string;
  url: string;
  sha256: string;
  bytes: number;
  curated: boolean;
  accuracy: Record<string, Grade>;
  secondsPer30s: { cpu: number; gpu: number | null };
  maxSeconds: number | null;
}
const generated = catalogueJson as unknown as {
  source: string;
  builtInAccuracy: Record<'parakeet-unified-en-0.6b' | 'granite-speech-5.0-470m-turboctc', Grade>;
  languageNames: Record<string, string>;
  models: CatalogueLocalModel[];
};

/** What Settings shows and what language and dictionary support follow from; download files live in main. */
export interface LocalModelInfo {
  key: string;
  name: string;
  description: string;
  /** Longest recording the model takes; null when unlimited. */
  maxSeconds: number | null;
  /** ISO 639-1 codes. */
  languages: string[];
  detectsLanguage: boolean;
  /** CPU download size, when it does not depend on what is already installed. */
  downloadBytes?: number;
  /** [letter grade, word error percent] per benchmarked language. */
  accuracy: Record<string, Grade>;
  /** Seconds to transcribe 30 s of speech on the benchmark machine, when measured on this runtime. */
  secondsPer30s: { cpu: number; gpu: number | null } | null;
  /** Shipped before the catalogue; keeps its own runtime and local punctuation. */
  builtIn: boolean;
  /** Handy's curated picks sort ahead of the long tail. */
  curated: boolean;
}

export const LOCAL_MODEL_SOURCE = generated.source;

const builtIns: LocalModelInfo[] = [
  { key: 'parakeet', name: 'Parakeet', description: 'Best accuracy and formatting.',
    languages: ['en'], detectsLanguage: false, builtIn: true, curated: true, secondsPer30s: null, maxSeconds: null,
    accuracy: { en: generated.builtInAccuracy['parakeet-unified-en-0.6b'] } },
  { key: 'granite', name: 'Granite', description: 'Smaller and faster, with local punctuation and capitalization.',
    languages: ['en'], detectsLanguage: false, builtIn: true, curated: true, secondsPer30s: null, maxSeconds: null,
    accuracy: { en: generated.builtInAccuracy['granite-speech-5.0-470m-turboctc'] } },
];

/** Built-ins first, then the catalogue in Handy's ranking: the "Recommended" order. */
export const LOCAL_MODEL_INFO: readonly LocalModelInfo[] = [
  ...builtIns,
  ...generated.models.map((model): LocalModelInfo => ({
    key: model.key, name: model.name, description: model.description, languages: model.languages,
    detectsLanguage: model.detectsLanguage, downloadBytes: model.bytes, builtIn: false, curated: model.curated,
    accuracy: model.accuracy, secondsPer30s: model.secondsPer30s, maxSeconds: model.maxSeconds,
  })),
];

const byKey = new Map(LOCAL_MODEL_INFO.map(model => [model.key, model]));
export const localModelInfo = (key: string): LocalModelInfo | undefined => byKey.get(key);
export const CATALOGUE_LOCAL_MODELS: readonly CatalogueLocalModel[] = generated.models;

/** English name for an ISO code any local model lists. */
export const languageName = (code: string): string => generated.languageNames[code] ?? code;
