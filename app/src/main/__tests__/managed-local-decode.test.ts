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
  it('does not loop when the recovery decode is also blank', async () => {
    const { recognizer, waves } = recognizerBoundary(['', '']);
    const samples = Float32Array.from({ length: 800 }, (_, i) => Math.sin(i * 0.1) * 0.2);
    expect(await decodeManagedLocal(recognizer, { samples, sampleRate: 8000 })).toBe('');
    expect(waves).toHaveLength(2);
    expect(waves[1].samples.length).toBe(3360);
  });
});
