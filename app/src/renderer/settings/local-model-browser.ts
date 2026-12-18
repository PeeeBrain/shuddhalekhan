import { languageName, type LocalModelInfo } from '../../shared/local-models';

export type LocalModelSort = 'recommended' | 'smallest' | 'accurate' | 'fastest';
export interface LocalModelQuery {
  search: string;
  /** An ISO code, or `all`. */
  language: string;
  sort: LocalModelSort;
  downloadedOnly: boolean;
}

/** The grade shown for a model: the filtered language's, else its only language's, else English's. */
export function displayedGrade(model: LocalModelInfo, language: string): { language: string; grade: string; error: number } | null {
  const code = language !== 'all' ? language : model.languages.length === 1 ? model.languages[0] : 'en';
  const cell = model.accuracy[code];
  return cell ? { language: code, grade: cell[0], error: cell[1] } : null;
}

/** Filters and orders the catalogue; `sizeOf` answers for built-ins whose size depends on installed files. */
export function browseLocalModels(models: readonly LocalModelInfo[], query: LocalModelQuery, {
  installed,
  sizeOf,
}: {
  installed: ReadonlySet<string>;
  sizeOf: (model: LocalModelInfo) => number | undefined;
}): LocalModelInfo[] {
  const words = query.search.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = models.filter(model => {
    if (query.downloadedOnly && !installed.has(model.key)) return false;
    if (query.language !== 'all' && !model.languages.includes(query.language)) return false;
    const text = `${model.name} ${model.description} ${model.languages.map(languageName).join(' ')}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
  // Unknown values sort last in every order; ties keep the catalogue's recommended order.
  const last = (value: number | undefined) => value ?? Number.POSITIVE_INFINITY;
  const rank: Record<LocalModelSort, (model: LocalModelInfo) => number> = {
    recommended: model => (installed.has(model.key) ? 0 : 2) + (model.curated ? 0 : 1),
    smallest: model => last(sizeOf(model)),
    accurate: model => last(displayedGrade(model, query.language)?.error),
    fastest: model => last(model.secondsPer30s?.cpu),
  };
  const score = rank[query.sort];
  return matches
    .map((model, index) => ({ model, index, value: score(model) }))
    .sort((a, b) => a.value - b.value || a.index - b.index)
    .map(item => item.model);
}
