import { describe, expect, it } from 'bun:test';
import { decodeManagedLocal, decodeWindow, type LocalRecognizer } from '../managed-local-decode';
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

describe('word windows', () => {
  // Each decode returns the next result; a window keeps the words whose first token starts in its span.
  function recognizerReturning(results: { text: string; tokens: string[]; timestamps: number[] }[]) {
    let decodes = 0;
    return {
      createStream: () => ({ acceptWaveform: () => {} }),
      decodeAsync: async () => results[decodes++],
    } satisfies LocalRecognizer;
  }
  const samples = Float32Array.from({ length: 16_000 * 4 }, (_, i) => Math.sin(i * 0.1) * 0.2);
  const wave = { samples, sampleRate: 16_000 };

  it('a window keeps the words that start in its span, once, across the edge of the next window', async () => {
    const result = { text: 'hello there friend', tokens: ['▁hel', 'lo', '▁there', '▁friend'], timestamps: [0.5, 0.6, 1.9, 2.4] };
    expect(await decodeManagedLocal(recognizerReturning([result]), wave, [], undefined, { from: 1, to: 2.2 })).toBe('there');
    expect(await decodeManagedLocal(recognizerReturning([result]), wave, [], undefined, { from: 2.2, to: 4 })).toBe('friend');
  });

  it.each([
    { name: 'a closing quote before punctuation', tokens: ['▁"', 'Stop', '!', '"', ')', '▁now'], text: '"Stop!") now' },
    { name: 'a possessive after an abbreviation', tokens: ['▁U', '.', 'S', '.', "'", 's', '▁law'], text: "U.S.'s law" },
  ])('a window keeps $name attached to its word', async ({ tokens, text }: { tokens: string[]; text: string }) => {
    const result = { text, tokens, timestamps: tokens.map((_, i) => 1 + i * 0.2) };
    expect(await decodeManagedLocal(recognizerReturning([result]), wave, [], undefined, { from: 0.9, to: 2.6 })).toBe(text);
  });

  it('a retry that padded the audio reports its word times without the padding', async () => {
    const recognizer = recognizerReturning([
      { text: '', tokens: [], timestamps: [] },
      { text: 'there', tokens: ['▁there'], timestamps: [2.06] },
    ]);
    expect(await decodeManagedLocal(recognizer, wave, [], undefined, { from: 1.5, to: 1.95 })).toBe('there');
  });
});

describe('a word next to the cut between two windows', () => {
  type Decoded = { text: string; tokens: string[]; timestamps: number[] };
  /** Words as a decode returns them: one token per word, each starting with the SentencePiece space. */
  const decodedOf = (words: [string, number][]): Decoded => ({
    text: words.map(([word]) => word).join(' '),
    tokens: words.map(([word]) => `▁${word}`),
    timestamps: words.map(([, at]) => at),
  });
  // A word every second keeps every gap under the 1.2 s that triggers a second attempt.
  const steady = Array.from({ length: 15 }, (_, i): [string, number] => [`w${i + 1}`, i + 1]);
  const tail: [string, number][] = [['tenfold', 17.2], ['more', 18.2], ['last', 19.2]];
  const tone = Float32Array.from({ length: 16_000 * 20 }, (_, i) => Math.sin(i * 0.2) * 0.3);
  const scripted = (results: Decoded[]): LocalRecognizer => ({
    createStream: () => ({ acceptWaveform: () => {} }),
    decodeAsync: async () => results.shift() as Decoded,
  });

  // The same word is timed on either side of the first window's nominal end (16.10 s) by the two decodes.
  it.each([
    { name: 'first window hears it before the cut, the second after', first: 16.08, second: 16.12 },
    { name: 'first window hears it after the cut, the second before', first: 16.12, second: 16.08 },
  ])('is kept exactly once when $name', async ({ first, second }: { first: number; second: number }) => {
    const wave = { samples: tone, sampleRate: 16_000 };
    const one = await decodeWindow(scripted([decodedOf([...steady, ['gift', first], ...tail])]), wave, [], undefined,
      { from: 0, to: 16.1 }, true);
    const two = await decodeWindow(scripted([decodedOf([...steady, ['gift', second], ...tail])]), wave, [], undefined,
      { from: one.end, to: 20 }, false);
    expect([one.text, two.text].join(' ')).toBe([...steady.map(([word]) => word), 'gift', 'tenfold', 'more', 'last'].join(' '));
  });

  // Close words around the nominal end (16.10 s) move the cut past one of them, in either direction.
  it.each([
    { name: 'back', near: [['near', 16.05], ['by', 16.3], ['the', 16.55], ['edge', 16.8]] },
    { name: 'forward', near: [['near', 15.3], ['by', 15.55], ['the', 15.8], ['edge', 16.15]] },
  ] as { name: string; near: [string, number][] }[])('is kept exactly once when the cut moves $name past it', async ({ near }: { near: [string, number][] }) => {
    const wave = { samples: tone, sampleRate: 16_000 };
    const words = [...steady, ...near, ...tail].sort((x, y) => x[1] - y[1]);
    const one = await decodeWindow(scripted([decodedOf(words)]), wave, [], undefined, { from: 0, to: 16.1 }, true);
    const two = await decodeWindow(scripted([decodedOf(words)]), wave, [], undefined, { from: one.end, to: 20 }, false);
    expect(`${one.text} ${two.text}`).toBe(words.map(([word]) => word).join(' '));
  });

  // Two real decodes of one sentence: `amazement, and` and `amazement,'and`, the quote with no space before it.
  it.each(['first', 'second'])('is kept exactly once when only the %s window opens a quote there without a space', async (quoted: string) => {
    const wave = { samples: tone, sampleRate: 16_000 };
    const decoded = (quote: boolean): Decoded => {
      const before = decodedOf([...steady, ['amazement', 15.7]]), after = decodedOf([['such', 16.8], ...tail]);
      return { text: 'heard', tokens: [...before.tokens, ',', ...quote ? ["'", 'and'] : ['▁and'], ...after.tokens],
        timestamps: [...before.timestamps, 16.4, ...quote ? [16.5, 16.6] : [16.6], ...after.timestamps] };
    };
    const one = await decodeWindow(scripted([decoded(quoted === 'first')]), wave, [], undefined, { from: 0, to: 16.1 }, true);
    const two = await decodeWindow(scripted([decoded(quoted === 'second')]), wave, [], undefined, { from: one.end, to: 20 }, false);
    expect(`${one.text} ${two.text}`.replace("'", '')).toBe([...steady.map(([word]) => word), 'amazement, and such tenfold more last'].join(' '));
  });
});

describe('skipped speech in a window', () => {
  // Scripted decodes: each call returns the next result. Audio is 8 s of a 220 Hz tone unless a test says otherwise.
  function scriptedRecognizer(results: { text: string; tokens: string[]; timestamps: number[] }[]) {
    const calls = { count: 0 };
    return {
      calls,
      recognizer: {
        createStream: () => ({ acceptWaveform: () => {} }),
        decodeAsync: async () => { calls.count++; return results[calls.count - 1]; },
      } satisfies LocalRecognizer,
    };
  }
  const tone = Float32Array.from({ length: 16_000 * 8 }, (_, i) => Math.sin(i * 0.2) * 0.3);
  const words = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];

  it('a window whose first decode skips loud speech returns the words of the decode that heard it', async () => {
    const first = { text: 'one seven', tokens: ['▁one', '▁seven'], timestamps: [0.5, 6.6] };
    // The second attempt runs on audio with 0.5 s of silence in front, so its word times are 0.5 s late.
    const second = {
      text: words.join(' '),
      tokens: words.map((word, i) => `${i ? '▁' : ''}${word}`),
      timestamps: words.map((_, i) => 1 + i),
    };
    const { recognizer, calls } = scriptedRecognizer([first, second]);
    expect(await decodeManagedLocal(recognizer, { samples: tone, sampleRate: 16_000 }, [], undefined, { from: 0, to: 8 }))
      .toBe(words.join(' '));
    expect(calls.count).toBe(2);
  });

  it('a window with a long quiet pause is decoded once', async () => {
    const quiet = Float32Array.from(tone, (value, i) => (i >= 2 * 16_000 && i < 7 * 16_000 ? 0 : value));
    const { recognizer, calls } = scriptedRecognizer([{ text: 'one two seven', tokens: ['▁one', '▁two', '▁seven'], timestamps: [0.5, 1.5, 7.2] }]);
    expect(await decodeManagedLocal(recognizer, { samples: quiet, sampleRate: 16_000 }, [], undefined, { from: 0, to: 8 }))
      .toBe('one two seven');
    expect(calls.count).toBe(1);
  });
});
