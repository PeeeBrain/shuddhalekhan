import type { OfflineRecognizer, OfflineStream } from 'sherpa-onnx-node';

export type LocalRecognizer = Pick<OfflineRecognizer, 'decodeAsync'> & {
  createStream(dictionary?: readonly string[]): OfflineStream;
  format?(text: string, dictionary: readonly string[]): string;
  /** Decode at most 30 s at a time, without Parakeet's blank retry; IndicConformer's encoder memory grows with the square of the input. */
  segmented?: boolean;
};

type Wave = Parameters<OfflineStream['acceptWaveform']>[0];

/** Shared by the utility process and eval so both exercise the same recovery path. */
export async function decodeManagedLocal(recognizer: LocalRecognizer, wave: Wave, dictionary: readonly string[] = []): Promise<string> {
  if (!recognizer.segmented) return decodeWithRetry(recognizer, wave, dictionary);
  const texts: string[] = [];
  const pad = Math.round(wave.sampleRate / 2);
  for (const [start, end] of segments(wave)) {
    // A piece that starts or ends mid-sentence decodes as garbage; half a second of silence at each cut fixes it.
    const lead = start > 0 ? pad : 0;
    const samples = new Float32Array(lead + end - start + (end < wave.samples.length ? pad : 0));
    samples.set(wave.samples.subarray(start, end), lead);
    texts.push((await decodeOnce(recognizer, { samples, sampleRate: wave.sampleRate }, dictionary)).trim());
  }
  return texts.filter(Boolean).join(' ');
}

async function decodeOnce(recognizer: LocalRecognizer, wave: Wave, dictionary: readonly string[]): Promise<string> {
  const stream = dictionary.length ? recognizer.createStream(dictionary) : recognizer.createStream();
  stream.acceptWaveform(wave);
  return (await recognizer.decodeAsync(stream)).text;
}

/** Pieces of at most 30 s, each cut in the quietest 100 ms of its last 10 s. Mirrors iOS IndicConformerFeatures. */
function segments({ samples, sampleRate }: Wave): Array<[number, number]> {
  const longest = 30 * sampleRate, search = 10 * sampleRate, window = Math.round(sampleRate / 10), hop = Math.round(sampleRate / 100);
  const ranges: Array<[number, number]> = [];
  let start = 0;
  while (samples.length - start > longest) {
    let cut = start + longest - window, quietest = Infinity;
    for (let candidate = start + longest - search; candidate <= start + longest - window; candidate += hop) {
      let energy = 0;
      for (let i = candidate; i < candidate + window; i++) energy += samples[i] * samples[i];
      if (energy < quietest) [cut, quietest] = [candidate, energy];
    }
    ranges.push([start, cut + (window >> 1)]);
    start = cut + (window >> 1);
  }
  ranges.push([start, samples.length]);
  return ranges;
}

async function decodeWithRetry(recognizer: LocalRecognizer, wave: Wave, dictionary: readonly string[]): Promise<string> {
  const text = await decodeOnce(recognizer, wave, dictionary);
  if (text.trim()) return text;

  let peak = 0;
  for (const sample of wave.samples) peak = Math.max(peak, Math.abs(sample));
  // Do not amplify digital silence or near-silent quantization noise into a second attempt.
  if (peak < 0.001) return text;

  // Parakeet occasionally returns no tokens for speech. Retry only that failure, never rewrite a result.
  const padding = Math.round(wave.sampleRate * 0.16);
  const samples = new Float32Array(wave.samples.length + padding * 2);
  const gain = Math.min(8, 0.9 / peak);
  for (let i = 0; i < wave.samples.length; i++) samples[padding + i] = wave.samples[i] * gain;
  return decodeOnce(recognizer, { samples, sampleRate: wave.sampleRate }, dictionary);
}
