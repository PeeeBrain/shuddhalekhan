import { describe, expect, it } from 'bun:test';
import { isNearSilent, LoudRunDetector } from '../dictation-admission';

const ms = (duration: number) => duration * 16;

/** Deterministic white noise at an RMS level in dBFS. */
function noise(dbfs: number, samples: number, seed = 1): number[] {
  const amplitude = 10 ** (dbfs / 20) * Math.sqrt(3) * 32_768; // uniform RMS = a/√3
  let state = seed;
  return Array.from({ length: samples }, () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return Math.round((state / 2 ** 30 - 1) * amplitude);
  });
}

/** A 200 Hz tone at an RMS level in dBFS; stands in for voiced speech. */
const tone = (dbfs: number, samples: number) =>
  Array.from({ length: samples }, (_, i) => Math.round(10 ** (dbfs / 20) * Math.SQRT2 * 32_768 * Math.sin(i * 2 * Math.PI * 200 / 16_000)));

const clip = (...parts: number[][]) => Int16Array.from(parts.flat());

describe('isNearSilent', () => {
  it.each([
    ['room noise alone', clip(noise(-72, ms(1500))), true],
    ['a louder constant floor alone', clip(noise(-60, ms(2000))), true],
    ['loud key clicks at press and release', clip(noise(-20, ms(5), 3), noise(-72, ms(1000)), noise(-20, ms(5), 4), noise(-72, ms(300), 2)), true],
    ['whisper-level speech in silence', clip(noise(-80, ms(500)), tone(-43, ms(100)), noise(-80, ms(400), 2)), false],
    ['a short word 10 dB over the room, then a release tail', clip(noise(-70, ms(300)), tone(-60, ms(250)), noise(-70, ms(600), 2)), false],
    ['a word 3 dB over a -60 dBFS room', clip(noise(-60, ms(300)), tone(-57, ms(300)), noise(-60, ms(600), 2)), false],
    ['a quiet word between noise-suppressed (zeroed) pauses', clip(new Array(ms(300)).fill(0), tone(-60, ms(300)), new Array(ms(600)).fill(0)), false],
    ['ordinary speech', clip(tone(-25, ms(1000))), false],
    // A muted or broken device: recognition's no-speech notice should name the microphone.
    ['digital silence', clip(new Array(ms(1000)).fill(0)), false],
  ] as const)('%s → %p', (_name: string, pcm: Int16Array, silent: boolean) => {
    expect(isNearSilent(pcm)).toBe(silent);
  });

  it('judges only audio after the skipped prefix', () => {
    const media = noise(-30, ms(450));
    expect(isNearSilent(clip(media, noise(-72, ms(1000))), ms(450))).toBe(true);
    // The device worked a moment ago, so zeros after the press are not a device diagnostic.
    expect(isNearSilent(clip(media, new Array(ms(1000)).fill(0)), ms(450))).toBe(true);
    expect(isNearSilent(clip(new Array(ms(1450)).fill(0)), ms(450))).toBe(false);
  });
});

describe('LoudRunDetector', () => {
  it('admits a recording in progress only where the gate would admit the finished one', () => {
    const skip = ms(300);
    const clips = [
      clip(tone(-25, ms(280)), noise(-72, ms(1500))), // only the start cue, which the gate skips
      clip(noise(-72, ms(700)), noise(-20, ms(5), 3), noise(-72, ms(700))), // a key click
      clip(noise(-72, ms(700)), tone(-48, ms(100)), noise(-72, ms(700))), // a short quiet word
      clip(noise(-72, ms(700)), tone(-60, ms(300)), noise(-72, ms(700))), // speech only the whole clip can show
    ];
    const heard = clips.map((pcm) => {
      const detector = new LoudRunDetector();
      let loud = false;
      // 20 ms batches, as the renderer sends them.
      for (let at = 0; at < pcm.length; at += 320) loud = detector.push(pcm.subarray(at, at + 320), skip);
      return loud;
    });
    expect(heard).toEqual([false, false, true, false]);
    expect(clips.map(pcm => !isNearSilent(pcm, skip))).toEqual([false, false, true, true]);
  });
});
