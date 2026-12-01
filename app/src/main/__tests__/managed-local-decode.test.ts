import { describe, expect, it } from 'bun:test';
import { decodeManagedLocal, type LocalRecognizer } from '../managed-local-decode';
import type { OfflineStream } from 'sherpa-onnx-node';

// Model inference stays in the opt-in eval. This fake records the actual native waveform boundary.
function recognizerBoundary(texts: string[]) {
  const waves: Parameters<OfflineStream['acceptWaveform']>[0][] = [];
  const dictionaries: Array<readonly string[] | undefined> = [];
  let decodes = 0;
  const recognizer = {
    createStream: dictionary => {
      dictionaries.push(dictionary);
      return { acceptWaveform: wave => { waves.push(wave); } };
    },
    decodeAsync: async () => ({ text: texts[decodes++] ?? '', tokens: [], timestamps: [], durations: [], ys_log_probs: [] }),
  } satisfies LocalRecognizer;
  return { recognizer, waves, dictionaries };
}

describe('local recognition recovery', () => {
  it('retries a blank voiced decode once with bounded gain and acoustic context, preserving the recording', async () => {
    const { recognizer, waves, dictionaries } = recognizerBoundary(['', 'Recovered speech']);
    const samples = Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i * 0.1) * 0.25);
    const before = samples.slice();
    await decodeManagedLocal(recognizer, { samples, sampleRate: 16_000 }, ['Shuddhalekhan']);

    expect(waves).toHaveLength(2);
    expect(dictionaries).toEqual([['Shuddhalekhan'], ['Shuddhalekhan']]);
    expect(samples).toEqual(before);
    const retry = waves[1];
    expect(retry.sampleRate).toBe(16_000);
    expect(retry.samples.length).toBe(6720);
    expect(retry.samples.slice(0, 2560).every(sample => sample === 0)).toBe(true);
    expect(retry.samples.slice(-2560).every(sample => sample === 0)).toBe(true);
    expect(retry.samples[2560 + 100]).toBeCloseTo(before[100] * 3.6, 4);
    expect(Math.max(...retry.samples.map(Math.abs))).toBeCloseTo(0.9, 4);
  });

  it('does not retry silence, quiet noise, or an already recognized utterance', async () => {
    for (const [text, amplitude] of [['', 0], ['', 0.00001], ['Keep this exact text.', 0.5]] as const) {
      const { recognizer, waves } = recognizerBoundary([text]);
      const result = await decodeManagedLocal(recognizer, {
        samples: Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i * 0.1) * amplitude),
        sampleRate: 16_000,
      });
      expect(result).toBe(text);
      expect(waves).toHaveLength(1);
    }
  });

  it('does not loop when the recovery decode is also blank', async () => {
    const { recognizer, waves } = recognizerBoundary(['', '']);
    const samples = Float32Array.from({ length: 800 }, (_, i) => Math.sin(i * 0.1) * 0.2);
    expect(await decodeManagedLocal(recognizer, { samples, sampleRate: 8000 })).toBe('');
    expect(waves).toHaveLength(2);
    expect(waves[1].samples.length).toBe(3360);
  });

  it('decodes a long IndicConformer recording in pieces cut at its pauses, padding each cut with silence and never retrying a blank piece', async () => {
    const { recognizer, waves } = recognizerBoundary(['पहिला', '', 'तिसरा']);
    const samples = new Float32Array(70 * 16_000).fill(0.1);
    for (const pause of [25 * 16_000, 52 * 16_000]) samples.fill(0, pause, pause + 3200);
    const text = await decodeManagedLocal({ ...recognizer, segmented: true }, { samples, sampleRate: 16_000 });

    expect(text).toBe('पहिला तिसरा');
    expect(waves).toHaveLength(3);
    const pad = 8000;
    const lengths = waves.map(({ samples: piece }, i) => {
      if (i > 0) expect(piece.subarray(0, pad).every(sample => sample === 0)).toBe(true);
      if (i < 2) expect(piece.subarray(-pad).every(sample => sample === 0)).toBe(true);
      return piece.length - (i > 0 ? pad : 0) - (i < 2 ? pad : 0);
    });
    expect(lengths.reduce((sum, length) => sum + length, 0)).toBe(samples.length);
    expect(lengths[0]).toBeGreaterThan(25 * 16_000);
    expect(lengths[0]).toBeLessThan(25 * 16_000 + 3200);
    expect(lengths[0] + lengths[1]).toBeGreaterThan(52 * 16_000);
    expect(lengths[0] + lengths[1]).toBeLessThan(52 * 16_000 + 3200);
  });
});
