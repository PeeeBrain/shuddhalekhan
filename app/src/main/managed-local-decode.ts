import type { OfflineRecognizer, OfflineRecognizerResult, OfflineStream } from 'sherpa-onnx-node';

export type LocalRecognizer = Pick<OfflineRecognizer, 'decodeAsync'> & {
  /** `language` is a recognition hint; engines that cannot take one ignore it. */
  createStream(dictionary?: readonly string[], language?: string): OfflineStream;
  format?(text: string, dictionary: readonly string[]): string;
};

type Wave = Parameters<OfflineStream['acceptWaveform']>[0];
/** A window keeps the words that start in [from, to) seconds of the audio it was decoded from. */
export interface WordWindow { from: number; to: number }
/** `end` is where the next window starts, in seconds of the same audio: the middle of a gap between words. */
export interface WindowReply { text: string; end: number }

const BLOCK = 1600; // 100 ms at 16 kHz: the level grain of the skipped-speech check
const GAP_SECONDS = 1.2; // skipped speech this long or longer decodes the window again
const SPEECH_FALLBACK_DB = -42; // the speech level when a decode has five tokens or fewer

/** Shared by the utility process and eval so both exercise the same recovery path. */
export async function decodeManagedLocal(
  recognizer: LocalRecognizer,
  wave: Wave,
  dictionary: readonly string[] = [],
  language?: string,
  keep?: WordWindow,
): Promise<string> {
  if (keep) return (await decodeWindow(recognizer, wave, dictionary, language, keep, false)).text;
  return (await decodeWithRetry(recognizer, wave, dictionary, language)).result.text;
}

/**
 * One decode, retried once with padding when Parakeet returns no words for audible audio. `lead` pads the first
 * decode with silence on both sides. `shift` is the time the returned word times must move back by.
 */
async function decodeWithRetry(
  recognizer: LocalRecognizer,
  wave: Wave,
  dictionary: readonly string[],
  language: string | undefined,
  lead = 0,
): Promise<{ result: DecodeResult; shift: number }> {
  const decode = async (input: Wave): Promise<DecodeResult> => {
    const stream = dictionary.length || language ? recognizer.createStream(dictionary.length ? dictionary : undefined, language) : recognizer.createStream();
    stream.acceptWaveform(input);
    return await recognizer.decodeAsync(stream);
  };
  const pad = Math.round(wave.sampleRate * lead);
  const first = await decode(lead
    ? { samples: withSilence(wave.samples, pad), sampleRate: wave.sampleRate } : wave);
  if (first.text.trim()) return { result: first, shift: lead };

  let peak = 0;
  for (const sample of wave.samples) peak = Math.max(peak, Math.abs(sample));
  // Do not amplify digital silence or near-silent quantization noise into a second attempt.
  if (peak < 0.001) return { result: first, shift: lead };

  // Parakeet occasionally returns no tokens for speech. Retry only that failure, never rewrite a result.
  const padding = Math.round(wave.sampleRate * 0.16);
  const samples = new Float32Array(wave.samples.length + padding * 2);
  const gain = Math.min(8, 0.9 / peak);
  for (let i = 0; i < wave.samples.length; i++) samples[padding + i] = wave.samples[i] * gain;
  return { result: await decode({ samples, sampleRate: wave.sampleRate }), shift: padding / wave.sampleRate };
}

/**
 * Parakeet sometimes stops producing words part-way through audio that holds speech. When the window leaves
 * 1.2 s or more of such speech without words, it is decoded again: with 4 s of left context, then with 0.5 s of
 * silence on both sides. The attempt with the least skipped speech wins. Normal speech measures at most 1 s here.
 * A window that is followed by another (`moveEnd`) ends in the widest gap between word starts near `keep.to`,
 * so a word next to the cut is kept by exactly one of the two windows. The skip check uses the unmoved `keep.to`.
 */
export async function decodeWindow(recognizer: LocalRecognizer, wave: Wave, dictionary: readonly string[], language: string | undefined,
  keep: WordWindow, moveEnd: boolean): Promise<WindowReply> {
  const plans = keep.from > 0
    ? [{ drop: 0, lead: 0 }, { drop: keep.from - 4, lead: 0 }, { drop: 0, lead: 0.5 }]
    : [{ drop: 0, lead: 0 }, { drop: 0, lead: 0.5 }];
  let best: WindowReply & { skipped: number } | undefined;
  for (const { drop, lead } of plans) {
    const samples = wave.samples.subarray(Math.round(drop * wave.sampleRate));
    const attempt = { samples, sampleRate: wave.sampleRate };
    const { result, shift } = await decodeWithRetry(recognizer, attempt, dictionary, language, lead);
    const window = { from: keep.from - drop, to: keep.to - drop };
    const skipped = skippedSeconds(samples, result.timestamps.map(time => time - shift), window);
    if (!best || skipped < best.skipped) {
      const end = moveEnd ? cutPoint(result, window.to, shift) : window.to;
      best = { skipped, text: keptWords(result, { from: window.from, to: end }, shift), end: end + drop };
    }
    if (skipped < GAP_SECONDS) break;
  }
  return best ?? { text: '', end: keep.to };
}

/** The middle of the widest gap between word starts within a second of `to`; the first gap wins a tie. */
function cutPoint(result: DecodeResult, to: number, shift: number): number {
  const starts = wordsOf(result, shift).map(word => word.at).filter(at => at > to - 1 && at < to + 1);
  const points = [to - 1, ...starts, to + 1];
  let widest = -1;
  let end = to;
  for (let k = 0; k + 1 < points.length; k++) {
    const gap = points[k + 1] - points[k];
    if (gap > widest) { widest = gap; end = (points[k] + points[k + 1]) / 2; }
  }
  return end;
}

/** Seconds of the longest stretch between kept token times that holds speech-level audio with no token in it. */
function skippedSeconds(samples: Float32Array, times: number[], { from, to }: WordWindow): number {
  const blocks = Math.floor(samples.length / BLOCK);
  const db: number[] = [];
  for (let i = 0; i < blocks; i++) {
    let energy = 0;
    for (let j = i * BLOCK; j < (i + 1) * BLOCK; j++) energy += samples[j] * samples[j];
    db.push(10 * Math.log10(energy / BLOCK + 1e-12));
  }
  const block = (time: number) => Math.min(blocks - 1, Math.max(0, Math.floor(time * 10)));
  const levels = times.map(time => db[block(time)]).sort((x, y) => x - y);
  const speech = levels.length > 5 ? levels[levels.length >> 1] : SPEECH_FALLBACK_DB;
  const edges = [from, ...times.filter(time => time >= from && time < to), to];
  let longest = 0;
  for (let k = 0; k + 1 < edges.length; k++) {
    // The first 0.4 s after a token and the last 0.1 s before the next are not counted: a word's tail is not a skip.
    let quiet = 0;
    for (let i = Math.floor(edges[k] * 10) + 4; i < Math.floor(edges[k + 1] * 10) - 1 && i < blocks; i++) {
      if (db[i] > speech - 18) quiet++;
    }
    longest = Math.max(longest, quiet / 10);
  }
  return longest;
}

function withSilence(samples: Float32Array, pad: number): Float32Array {
  const padded = new Float32Array(samples.length + pad * 2);
  padded.set(samples, pad);
  return padded;
}

type DecodeResult = OfflineRecognizerResult;

/**
 * A word starts at a token that begins with a space (or the SentencePiece space), or at a quote that opens right
 * after punctuation: Parakeet can leave out that space, and `amazement,'and` is two words.
 */
function wordsOf(result: DecodeResult, shift: number): { at: number; text: string }[] {
  const words: { at: number; text: string }[] = [];
  result.tokens.forEach((token, index) => {
    const text = token.replace(/▁/g, ' ');
    // Not a closing quote (`"Stop!")`) or a possessive (`U.S.'s`).
    const opensQuote = /^["']$/.test(text) && /[.,?!;:]$/.test(words.at(-1)?.text ?? '')
      && /^(?!s\b)[\p{L}\p{N}]/u.test(result.tokens.slice(index + 1, index + 3).join(''));
    if (!words.length || opensQuote || /^\s/.test(text)) words.push({ at: result.timestamps[index] - shift, text });
    else words[words.length - 1].text += text;
  });
  return words;
}

function keptWords(result: DecodeResult, { from, to }: WordWindow, shift: number): string {
  return wordsOf(result, shift).filter(word => word.at >= from && word.at < to).map(word => word.text.trim()).join(' ');
}
