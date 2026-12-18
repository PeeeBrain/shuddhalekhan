import { expect, test } from 'bun:test';
import type { DictationPreferences } from '../dictation-preference-schema';
import { currentKeys, keyboardAutocorrect, keyDiagram, keyRows, tapLearningState, type TapLearningReport } from '../tap-learning';

const preferences = (patch: Partial<DictationPreferences>): DictationPreferences => ({
  style: 'polished', vocabularyEnabled: false, vocabulary: [], sessionMinutes: 10, cleanupEnabled: false, autocorrect: true,
  adaptiveTouch: true, ...patch,
});

const stored = (patch: Partial<TapLearningReport['report']>): TapLearningReport => ({
  receivedAt: 1_800_000_100,
  report: {
    enabled: true, saved: true, resetAt: 0, taps: 520, sessions: 4, neededTaps: 400, neededSessions: 3, ready: true, active: true, autocorrect: true,
    keys: { letters: ['q'], rows: [0], x: [50], width: [90], pitch: 140, height: 120, landX: [12], landY: [20], landTaps: [30],
      centreX: [5], centreY: [5] },
    ...patch,
  },
});

test('Typing Intelligence never shows taps learned before Reset Tap Learning', () => {
  const reset = preferences({ adaptiveTouchResetAt: 1_800_000_000 });
  const learnedBefore = stored({ resetAt: 0 });
  expect(tapLearningState(reset, learnedBefore)).toEqual({ kind: 'resetPending' });
  expect(currentKeys(tapLearningState(reset, learnedBefore), learnedBefore)).toBeNull();
  // The app drops its copy on reset; until the keyboard reports again, the reset is still pending.
  expect(tapLearningState(reset, null)).toEqual({ kind: 'resetPending' });
  const after = stored({ resetAt: 1_800_000_000, taps: 0, sessions: 1, ready: false, active: false });
  expect(tapLearningState(reset, after)).toMatchObject({ kind: 'learning', taps: 0 });
});

test('the switch reads as pending until the keyboard confirms it', () => {
  expect(tapLearningState(preferences({}), null)).toEqual({ kind: 'turningOn' });
  expect(tapLearningState(preferences({}), stored({ enabled: false, keys: undefined }))).toEqual({ kind: 'turningOn' });
  expect(tapLearningState(preferences({ adaptiveTouch: false }), stored({}))).toEqual({ kind: 'off', pending: true, resetPending: false });
  expect(tapLearningState(preferences({ adaptiveTouch: false }), stored({ enabled: false }))).toEqual({ kind: 'off', pending: false, resetPending: false });
  // Reset is offered while off too, and the keyboard keeps its file until it hears of it.
  expect(tapLearningState(preferences({ adaptiveTouch: false, adaptiveTouchResetAt: 1_800_000_000 }), null))
    .toEqual({ kind: 'off', pending: false, resetPending: true });
  expect(currentKeys(tapLearningState(preferences({ adaptiveTouch: false }), stored({})), stored({}))).toBeNull();
});

test('status follows what the keyboard reported, not what the app expects', () => {
  expect(tapLearningState(preferences({}), stored({}))).toEqual({ kind: 'active' });
  expect(tapLearningState(preferences({}), stored({ active: false }))).toEqual({ kind: 'standingBy' });
  expect(tapLearningState(preferences({}), stored({ ready: false, active: false, taps: 120, sessions: 2 })))
    .toEqual({ kind: 'learning', taps: 120, neededTaps: 400, sessions: 2, neededSessions: 3 });
  expect(tapLearningState(preferences({}), stored({ saved: false, ready: false, active: false, taps: 40, sessions: 1 })))
    .toMatchObject({ kind: 'sessionOnly', taps: 40 });
  // Keys with no taps behind them have nothing to draw.
  const empty = stored({ keys: { ...stored({}).report.keys!, landTaps: [0] } });
  expect(currentKeys(tapLearningState(preferences({}), empty), empty)).toBeNull();
});

test('Autocorrect turned off in the app counts only once the keyboard applied it', () => {
  const offInApp = preferences({ autocorrect: false });
  const check = (prefs: DictationPreferences, report: TapLearningReport) => keyboardAutocorrect(tapLearningState(prefs, report), prefs, report);
  // The keyboard still corrects with what it learned until its next keyboard session.
  expect(check(offInApp, stored({}))).toEqual({ off: false, pending: true });
  expect(check(offInApp, stored({ autocorrect: false, active: false }))).toEqual({ off: true, pending: false });
  expect(check(preferences({}), stored({ autocorrect: false, active: false }))).toEqual({ off: true, pending: true });
});

test('a key with too few taps of its own still shows a centre that moved with its row', () => {
  const keys = { ...stored({}).report.keys!, landX: [0], landY: [0], landTaps: [0], centreX: [0], centreY: [9] };
  expect(keyDiagram(keys, 300).keys[0]).toMatchObject({ taps: 0, moved: true });
  expect(keyRows(keys)[0].detail).toContain('Centre: moved 9% low');
  expect(keyRows({ ...keys, centreY: [0] })[0].detail).toBe('Not enough taps to show yet.');
});
