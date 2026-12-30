import { z } from 'zod';
import type { DictationPreferences } from './dictation-preference-schema';

const ints = z.array(z.number().int());

/** `KeyboardSession.TapLearning` as the app last heard it (`KeyboardReportFile.Stored`). */
export const tapLearningSchema = z.object({
  report: z.object({
    enabled: z.boolean(),
    saved: z.boolean(),
    resetAt: z.number(),
    taps: z.number().int().min(0),
    sessions: z.number().int().min(0),
    neededTaps: z.number().int().min(1),
    neededSessions: z.number().int().min(1),
    ready: z.boolean(),
    active: z.boolean(),
    autocorrect: z.boolean(),
    keys: z.object({
      letters: z.array(z.string()).min(1), rows: ints, x: ints, width: ints, pitch: z.number().int().min(1), height: z.number().int().min(1),
      landX: ints, landY: ints, landTaps: ints, centreX: ints, centreY: ints,
    }).optional(),
  }),
  receivedAt: z.number(),
});
export type TapLearningReport = z.infer<typeof tapLearningSchema>;
export type TapLearningKeys = NonNullable<TapLearningReport['report']['keys']>;

/** A learning setting that is off, or whose switch or reset the keyboard hasn't confirmed. */
export type UnsettledState =
  /**
   * `pending`: the keyboard still learns until it next syncs with the app. `resetPending`: it still
   * keeps what it learned until then.
   */
  | { kind: 'off'; pending: boolean; resetPending: boolean }
  /** On in the app; the keyboard hasn't confirmed since. */
  | { kind: 'turningOn' }
  /** Reset in the app; the keyboard hasn't confirmed since. */
  | { kind: 'resetPending' };

/** Null once the keyboard's `report` confirms the app's switch (`on`) and last reset. */
export function unsettledState(on: boolean, resetAt: number, report: { enabled: boolean; resetAt: number } | undefined): UnsettledState | null {
  const resetPending = resetAt > 0 && (!report || report.resetAt < resetAt);
  if (!on) return { kind: 'off', pending: !resetPending && report?.enabled === true, resetPending };
  if (resetPending) return { kind: 'resetPending' };
  return report?.enabled ? null : { kind: 'turningOn' };
}

export type TapLearningState =
  | UnsettledState
  /** Without Full Access the keyboard keeps what it learns in memory until it closes. */
  | { kind: 'sessionOnly'; taps: number; neededTaps: number; sessions: number; neededSessions: number }
  | { kind: 'learning'; taps: number; neededTaps: number; sessions: number; neededSessions: number }
  /** Learned enough, but autocorrect reads the standard keys: recent taps fit them better, or it doesn't read taps here. */
  | { kind: 'standingBy' }
  | { kind: 'active' };

/**
 * What Learn Where I Tap is doing, from the app's preferences and the keyboard's last report. The app's
 * switch and Reset reach the keyboard when it next connects to the app, so until the keyboard reports
 * them back they are pending, and anything it reported from before a reset is not shown.
 */
export function tapLearningState(preferences: DictationPreferences, stored: TapLearningReport | null): TapLearningState {
  const report = stored?.report;
  const unsettled = unsettledState(preferences.adaptiveTouch ?? false, preferences.adaptiveTouchResetAt ?? 0, report);
  if (unsettled || !report) return unsettled ?? { kind: 'turningOn' };
  const progress = { taps: report.taps, neededTaps: report.neededTaps, sessions: report.sessions, neededSessions: report.neededSessions };
  if (!report.saved) return { kind: 'sessionOnly', ...progress };
  if (report.active) return { kind: 'active' };
  if (report.ready) return { kind: 'standingBy' };
  return { kind: 'learning', ...progress };
}

/** The keys to draw: only from a report that is current (`tapLearningState` not pending) with taps behind some key. */
export function currentKeys(state: TapLearningState, stored: TapLearningReport | null): TapLearningKeys | null {
  if (!['sessionOnly', 'learning', 'standingBy', 'active'].includes(state.kind)) return null;
  const keys = stored?.report.keys;
  return keys && keys.landTaps.some(n => n > 0) ? keys : null;
}

/**
 * Autocorrect as the keyboard last applied it, from a current report: whether it is off there, and whether the
 * app's switch differs and so waits for the next sync. Learned centres are read only while it is on.
 */
export function keyboardAutocorrect(state: TapLearningState, preferences: DictationPreferences, stored: TapLearningReport | null) {
  const report = ['sessionOnly', 'learning', 'standingBy', 'active'].includes(state.kind) ? stored?.report : undefined;
  return {
    off: report?.autocorrect === false,
    pending: report !== undefined && (preferences.autocorrect ?? true) !== report.autocorrect,
  };
}

/** Taps behind an average at which its dot is drawn at full strength. */
export const fullEvidenceTaps = 30;

/**
 * Points for drawing `keys` `width` points wide: each key's frame, the average point its taps landed, and its
 * personal centre. Offsets are reported in hundredths of a keycap.
 */
export function keyDiagram(keys: TapLearningKeys, width: number) {
  const scale = width / 1000;
  const rows = Math.max(...keys.rows) + 1;
  const height = ((rows - 1) * keys.pitch + keys.height) * scale;
  const inside = (x: number, y: number) => ({ x: Math.min(width, Math.max(0, x)), y: Math.min(height, Math.max(0, y)) });
  const shapes = keys.letters.map((letter, i) => {
    const w = keys.width[i] * scale;
    const h = keys.height * scale;
    const cx = keys.x[i] * scale;
    const cy = (keys.rows[i] * keys.pitch + keys.height / 2) * scale;
    return {
      letter, frame: { x: cx - w / 2, y: cy - h / 2, width: w, height: h },
      landing: inside(cx + keys.landX[i] / 100 * w, cy + keys.landY[i] / 100 * h),
      centre: inside(cx + keys.centreX[i] / 100 * w, cy + keys.centreY[i] / 100 * h),
      taps: keys.landTaps[i],
      moved: keys.centreX[i] !== 0 || keys.centreY[i] !== 0,
      strength: Math.min(1, keys.landTaps[i] / fullEvidenceTaps),
    };
  });
  return { width, height, keys: shapes };
}

/** The Key by key list: a key with too few taps of its own shows no landing point, but its centre can
 * still have moved with the keys around it, and autocorrect reads that. */
export const keyRows = (keys: TapLearningKeys) => keys.letters.map((letter, i) => {
  const moved = keys.centreX[i] || keys.centreY[i];
  const centre = moved ? `moved ${describeOffset(keys.centreX[i], keys.centreY[i])}` : 'standard';
  return {
    id: `${letter}-${keys.x[i]}`,
    title: letter.toUpperCase(),
    detail: keys.landTaps[i] > 0 ? `Taps land ${describeOffset(keys.landX[i], keys.landY[i])} (about ${keys.landTaps[i]} taps). Centre: ${centre}.`
      : moved ? `Not enough taps of its own to show where they land. Centre: ${centre}, following the keys around it.`
      : 'Not enough taps to show yet.',
  };
});

/** "12% right, 20% low" from offsets in hundredths of a keycap. */
export function describeOffset(x: number, y: number): string {
  const parts = [
    x ? `${Math.abs(x)}% ${x > 0 ? 'right' : 'left'}` : '',
    y ? `${Math.abs(y)}% ${y > 0 ? 'low' : 'high'}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'on centre';
}
