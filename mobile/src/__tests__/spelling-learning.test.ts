import { expect, test } from 'bun:test';
import type { DictationPreferences } from '../dictation-preference-schema';
import { currentSpellings, describeChange, fixRates, spellingsState, type SpellingsReport } from '../spelling-learning';

const preferences = (patch: Partial<DictationPreferences> = {}): DictationPreferences => ({
  style: 'polished', vocabularyEnabled: false, vocabulary: [], sessionMinutes: 10, cleanupEnabled: false, autocorrect: true, ...patch,
});

const stored = (patch: Partial<SpellingsReport['report']> = {}): SpellingsReport => ({
  receivedAt: 1_800_000_100,
  report: {
    enabled: true, saved: true, inUse: true, resetAt: 0, words: 620, learned: 210, changed: 4, takenBack: 1, blockWords: 250,
    blocks: [{ words: 250, fixed: 20 }, { words: 250, fixed: 11 }, { words: 120, fixed: 0 }], changes: [],
    own: [{ word: 'aahey', uses: 12, insisted: 2 }], expected: [], ...patch,
  },
});

test('Learn My Spellings is on for someone who never opened its settings, and says when it is not helping', () => {
  expect(spellingsState(preferences(), stored())).toEqual({ kind: 'active' });
  expect(spellingsState(preferences(), stored({ inUse: false }))).toEqual({ kind: 'notInUse' });
  expect(spellingsState(preferences(), stored({ saved: false }))).toEqual({ kind: 'sessionOnly' });
  // Turned off in the app, still on in the keyboard until it syncs.
  expect(spellingsState(preferences({ personalSpellings: false }), stored()).kind).not.toBe('active');
});

test('Typing Intelligence never shows words learned before Erase Learned Spellings', () => {
  const erased = preferences({ personalSpellingsResetAt: 1_800_000_000 });
  const before = stored();
  expect(currentSpellings(spellingsState(erased, before), before)).toBeNull();
  const after = stored({ resetAt: 1_800_000_000 });
  expect(currentSpellings(spellingsState(erased, after), after)).toBe(after.report);
});

test('a change says what your spellings did, not what autocorrect does anyway', () => {
  const change = (typed: string, without: string, result: string, stood = true) => describeChange({ typed, without, with: result, stood });
  expect(change('Aahey', 'Ahe', 'Aahey')).toBe('Kept. Would have become “Ahe”.');
  expect(change('aahry', 'aahry', 'aahey')).toBe('Became “aahey”. Would have stayed as typed.');
  expect(change('aahry', 'sorry', 'aahey', false)).toBe('Became “aahey”. Would have become “sorry”. You changed it.');
});

test('words you fix are compared over full blocks only', () => {
  expect(fixRates(stored().report)).toEqual([8, 4.4]);
});
