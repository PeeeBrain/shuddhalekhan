import { z } from 'zod';
import type { DictationPreferences } from './dictation-preference-schema';
import { unsettledState, type UnsettledState } from './tap-learning';

const count = z.number().int().min(0);
const words = z.array(z.object({ word: z.string(), uses: count, insisted: count }));

/** `KeyboardSession.Spellings` as the app last heard it (`KeyboardReportFile.Stored`). */
export const spellingsSchema = z.object({
  report: z.object({
    enabled: z.boolean(),
    saved: z.boolean(),
    inUse: z.boolean(),
    resetAt: z.number(),
    words: count,
    learned: count,
    changed: count,
    takenBack: count,
    blockWords: count.min(1),
    blocks: z.array(z.object({ words: count, fixed: count })),
    changes: z.array(z.object({ typed: z.string(), without: z.string(), with: z.string(), stood: z.boolean() })),
    own: words,
    expected: words,
  }),
  receivedAt: z.number(),
});
export type SpellingsReport = z.infer<typeof spellingsSchema>;
export type Spellings = SpellingsReport['report'];

export type SpellingsState =
  | UnsettledState
  /** Autocorrect doesn't read them where the keyboard last was: Autocorrect or Hindi and Marathi Typing off, or another language. */
  | { kind: 'notInUse' }
  /** Without Full Access the keyboard keeps what it learns in memory until it closes. */
  | { kind: 'sessionOnly' }
  | { kind: 'active' };

/** What Learn My Spellings is doing; like `tapLearningState`. */
export function spellingsState(preferences: DictationPreferences, stored: SpellingsReport | null): SpellingsState {
  const report = stored?.report;
  const unsettled = unsettledState(preferences.personalSpellings ?? true, preferences.personalSpellingsResetAt ?? 0, report);
  if (unsettled || !report) return unsettled ?? { kind: 'turningOn' };
  if (!report.inUse) return { kind: 'notInUse' };
  return { kind: report.saved ? 'active' : 'sessionOnly' };
}

/** The report to show: only one that is current (nothing pending) with words behind it. */
export function currentSpellings(state: SpellingsState, stored: SpellingsReport | null): Spellings | null {
  if (!['notInUse', 'sessionOnly', 'active'].includes(state.kind)) return null;
  return stored && stored.report.words > 0 ? stored.report : null;
}

/** "12 times, 2 chosen": undone, retyped or picked, so counted for more. */
export const describeUse = ({ uses, insisted }: { uses: number; insisted: number }) =>
  `${uses} ${uses === 1 ? 'time' : 'times'}${insisted ? `, ${insisted} chosen` : ''}`;

/** What one word would have become without your spellings, and what it became. */
export function describeChange({ typed, without, with: result, stood }: Spellings['changes'][number]) {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const effect = same(result, typed) ? `Kept. Would have become “${without}”.`
    : same(without, typed) ? `Became “${result}”. Would have stayed as typed.`
    : `Became “${result}”. Would have become “${without}”.`;
  return stood ? effect : `${effect} You changed it.`;
}

/**
 * Words you went back to change per 100, in each full block of words: the first block typed, then the
 * latest ones. Blocks still filling are left out, as a few words say little.
 */
export const fixRates = ({ blocks, blockWords }: Spellings) =>
  blocks.filter(block => block.words >= blockWords).map(block => Math.round(block.fixed / block.words * 1000) / 10);
