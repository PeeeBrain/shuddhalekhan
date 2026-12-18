import { describe, expect, it } from 'bun:test';
import { LOCAL_MODEL_INFO } from '../../../shared/local-models';
import { browseLocalModels, displayedGrade } from '../local-model-browser';

const browse = (query: Partial<Parameters<typeof browseLocalModels>[1]>) => browseLocalModels(LOCAL_MODEL_INFO,
  { search: '', language: 'all', sort: 'recommended', downloadedOnly: false, ...query },
  { installed: new Set(), sizeOf: model => model.downloadBytes });

describe('local model browser', () => {
  it('finds models by the language a user types, not only by name', () => {
    const keys = browse({ search: 'hindi' }).map(model => model.key);
    expect(keys).toContain('Qwen3-ASR-0.6B');
    expect(keys).not.toContain('parakeet');
  });

  it('ranks Most accurate by the filtered language, so an English-only champion does not top Hindi', () => {
    const models = browse({ language: 'hi', sort: 'accurate' });
    expect(models.every(model => model.languages.includes('hi'))).toBe(true);
    const errors = models.map(model => displayedGrade(model, 'hi')?.error ?? Infinity);
    expect(errors).toEqual([...errors].sort((a, b) => a - b));
    expect(displayedGrade(models[0]!, 'hi')?.language).toBe('hi');
  });
});
