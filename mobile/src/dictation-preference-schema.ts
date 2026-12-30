import { z } from 'zod';

export const preferencesSchema = z.object({
  style: z.enum(['legacy', 'polished', 'casual', 'notes', 'verbatim']),
  vocabularyEnabled: z.boolean(),
  vocabulary: z.array(z.string()).max(100),
  sessionMinutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(30)]),
  cleanupEnabled: z.boolean(),
  // Missing from app builds before the keyboard's Autocorrect switch; Settings hides the switch there.
  autocorrect: z.boolean().optional(),
  // Hindi and Marathi Typing, also missing from older app builds.
  multilingualTyping: z.boolean().optional(),
  // Learn Where I Tap and Reset Tap Learning, also missing from older app builds.
  adaptiveTouch: z.boolean().optional(),
  adaptiveTouchResetAt: z.number().optional(),
  // Learn My Spellings and Erase Learned Spellings, also missing from older app builds.
  personalSpellings: z.boolean().optional(),
  personalSpellingsResetAt: z.number().optional(),
});
export type DictationPreferences = z.infer<typeof preferencesSchema>;
export type DictationStyle = DictationPreferences['style'];
export type SessionMinutes = DictationPreferences['sessionMinutes'];
