import type { OfflineRecognizer, OfflineStream } from 'sherpa-onnx-node';

export type LocalRecognizer = Pick<OfflineRecognizer, 'decodeAsync'> & {
  /** `language` is a recognition hint; engines that cannot take one ignore it. */
  createStream(dictionary?: readonly string[], language?: string): OfflineStream;
  format?(text: string, dictionary: readonly string[]): string;
};

/** Shared by the utility process and eval so both exercise the same recovery path. */
export async function decodeManagedLocal(
  recognizer: LocalRecognizer,
  wave: Parameters<OfflineStream['acceptWaveform']>[0],
  dictionary: readonly string[] = [],
  language?: string,
): Promise<string> {
  const decode = async (input: typeof wave) => {
    const stream = dictionary.length || language ? recognizer.createStream(dictionary.length ? dictionary : undefined, language) : recognizer.createStream();
    stream.acceptWaveform(input);
    return (await recognizer.decodeAsync(stream)).text;
  };
  const text = await decode(wave);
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
  return decode({ samples, sampleRate: wave.sampleRate });
}
