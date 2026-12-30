import { z } from 'zod';
import { speech } from './native-speech';
import { preferencesSchema, type DictationPreferences, type DictationStyle } from './dictation-preference-schema';
import { spellingsSchema, type SpellingsReport } from './spelling-learning';
import { tapLearningSchema, type TapLearningReport } from './tap-learning';

export type { DictationPreferences, DictationStyle, SessionMinutes } from './dictation-preference-schema';

const readinessSchema = z.object({
  keyboard: z.enum(['verified', 'unverified']),
  fullAccess: z.enum(['verified', 'unverified']),
  keyboardVerifiedForMs: z.coerce.number().int().min(0).max(10_000).optional(),
  microphone: z.enum(['granted', 'denied', 'undetermined']),
  cleanup: z.enum(['available', 'unavailable']),
  cleanupReason: z.string().optional(),
});
export type DictationReadiness = z.infer<typeof readinessSchema>;

const legacyPreferences: DictationPreferences = {
  style: 'legacy', vocabularyEnabled: false, vocabulary: [], sessionMinutes: 10, cleanupEnabled: false,
};

export async function getDictationPreferences(): Promise<DictationPreferences> {
  if (!speech?.getDictationPreferences) return legacyPreferences;
  return preferencesSchema.parse(await speech.getDictationPreferences());
}

export async function updateDictationPreferences(patch: Partial<DictationPreferences>): Promise<DictationPreferences> {
  if (!speech?.updateDictationPreferences) throw new Error('Install the updated app to change Dictation settings.');
  return preferencesSchema.parse(await speech.updateDictationPreferences(JSON.stringify(patch)));
}

export async function getDictationReadiness(): Promise<DictationReadiness> {
  if (!speech?.getDictationReadiness) {
    return { keyboard: 'unverified', fullAccess: 'unverified', microphone: 'undetermined',
      cleanup: 'unavailable', cleanupReason: 'Install the updated app.' };
  }
  return readinessSchema.parse(await speech.getDictationReadiness());
}

export async function requestDictationMicrophone(): Promise<boolean> {
  return await speech?.requestDictationMicrophone?.() ?? false;
}

/** Null before the keyboard reported, or on app builds without the report. */
export async function getTapLearning(): Promise<TapLearningReport | null> {
  const json = await speech?.getTapLearning?.();
  if (!json) return null;
  const parsed = tapLearningSchema.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : null;
}

/** `getTapLearning`, for Learn My Spellings. */
export async function getSpellings(): Promise<SpellingsReport | null> {
  const json = await speech?.getSpellings?.();
  if (!json) return null;
  const parsed = spellingsSchema.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : null;
}

/** Calls `listener` whenever the keyboard sends either report; no-op on builds without it. */
export function onTapLearning(listener: () => void): () => void {
  if (!speech?.getTapLearning) return () => {};
  const subscription = speech.addListener('onTapLearning', listener);
  return () => subscription.remove();
}

export function vocabularySummary(preferences: DictationPreferences) {
  const count = preferences.vocabulary.length;
  return preferences.vocabularyEnabled ? `${count} ${count === 1 ? 'Term' : 'Terms'}` : 'Off';
}

export function styleLabel(style: DictationStyle) {
  return style === 'legacy' ? 'Original' : style.charAt(0).toUpperCase() + style.slice(1);
}
