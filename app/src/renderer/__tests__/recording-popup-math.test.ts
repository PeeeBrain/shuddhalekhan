import { describe, expect, it } from 'bun:test';
import { BAND_COUNT, bandsFromSpectrum } from '../audio-level';
import { isWaveformSettled } from '../recording-popup-math';

describe('bandsFromSpectrum', () => {
  it('puts a voiced tone in its own band and leaves silent bands at rest', () => {
    const binHz = 16_000 / 512;
    const db = new Float32Array(256).fill(-120);
    db[Math.round(300 / binHz)] = -30;
    const bands = new Float32Array(BAND_COUNT);
    bandsFromSpectrum(db, binHz, bands);
    const loudest = bands.indexOf(Math.max(...bands));
    expect(bands[loudest]).toBeGreaterThan(0.8);
    expect([...bands].filter((_, band) => band !== loudest)).toEqual(new Array(BAND_COUNT - 1).fill(0));
    // 300 Hz is low voice: it lands in the lower half, near the field's centre.
    expect(loudest).toBeLessThan(BAND_COUNT / 2);
  });
});

describe('isWaveformSettled', () => {
  it('parks only when both target and smoothed level are silent', () => {
    expect(isWaveformSettled(0, 0.01)).toBe(true);
    expect(isWaveformSettled(0, 0.2)).toBe(false);
    expect(isWaveformSettled(0.2, 0)).toBe(false);
  });
});
