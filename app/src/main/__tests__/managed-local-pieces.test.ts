import { describe, expect, it } from 'bun:test';
import { createPieceSession, type PieceDecoder } from '../managed-local-pieces';

const RATE = 16_000;
const WORD_GAP = RATE / 10;

// Each word is a 220 Hz tone whose length (a multiple of 1000 samples) names it, separated by 0.1 s of silence.
// The decoder below stands in for the worker: it reports the words whose first sample falls in `keep`.
function wordsOf(lengths: number[]): Int16Array {
  const parts: Int16Array[] = [];
  for (const length of lengths) {
    const word = new Int16Array(length);
    for (let i = 0; i < length; i++) word[i] = Math.round(16_000 * Math.sin(2 * Math.PI * 220 * i / RATE));
    parts.push(word, new Int16Array(WORD_GAP));
  }
  const pcm = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { pcm.set(part, offset); offset += part.length; }
  return pcm;
}

function speechOf(count: number): number[] {
  return Array.from({ length: count }, (_, i) => 4000 + 1000 * ((i * 7 + 3) % 10));
}

function bytesOf(pcm: Int16Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(pcm.byteLength);
  bytes.set(new Uint8Array(pcm.buffer));
  return bytes;
}

/** The worker boundary: a window's words, by the time each starts, in the same format the worker returns. `move` shifts where each window ends. */
function workerLike(onDecode: (keep: { from: number; to: number }) => string | void = () => undefined, move = 0): PieceDecoder & { calls: number } {
  const decoder: PieceDecoder & { calls: number } = {
    calls: 0,
    async window(wav, keep) {
      decoder.calls++;
      const end = keep.to + move;
      return { text: wordsIn(wav, { from: keep.from, to: end }, onDecode), end };
    },
    async last(wav, keep, prefix) {
      decoder.calls++;
      return [prefix, wordsIn(wav, keep, onDecode)].filter(Boolean).join(' ');
    },
  };
  return decoder;
}

function wordsIn(wav: Uint8Array<ArrayBuffer>, keep: { from: number; to: number }, onDecode: (keep: { from: number; to: number }) => string | void): string {
  const replaced = onDecode(keep);
  if (replaced !== undefined) return replaced;
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.byteLength - 44) / 2);
  const words: string[] = [];
  let open = -1;
  let quiet = 0;
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]) >= 200) {
      if (open < 0) open = i;
      quiet = 0;
    } else if (open >= 0 && ++quiet === WORD_GAP / 2) {
      const at = open / RATE;
      if (at >= keep.from && at < keep.to) words.push(`w${Math.round((i - quiet - open + 1) / 1000)}`);
      open = -1;
    }
  }
  return words.join(' ');
}

function pushAll(session: ReturnType<typeof createPieceSession>, pcm: Uint8Array): void {
  for (let offset = 0; offset < pcm.byteLength; offset += 640) session.push(pcm.subarray(offset, Math.min(pcm.byteLength, offset + 640)));
}

describe('windowed recognition of a recording while it is captured', () => {
  it('a long recording is decoded as it is spoken, and each word comes out once, in order', async () => {
    const lengths = speechOf(110);
    const pcm = wordsOf(lengths);
    let markStarted = (): void => {};
    const firstStarted = new Promise<void>(resolve => { markStarted = resolve; });
    const decoder = workerLike(() => markStarted());
    const session = createPieceSession(decoder, () => 0);
    const bytes = bytesOf(pcm);
    const firstPart = 30 * RATE * 2;
    pushAll(session, bytes.subarray(0, firstPart));
    // The first window decodes before the rest is even spoken.
    await firstStarted;
    pushAll(session, bytes.subarray(firstPart));

    const text = await session.finish(pcm.byteLength, new AbortController().signal);

    expect(text).toBe(lengths.map(length => `w${Math.round(length / 1000)}`).join(' '));
    expect(decoder.calls).toBeGreaterThan(2);
  });

  it.each([-0.7, 0.7])('a window that ends %d s from its cut hands the words between to exactly one window', async (move: number) => {
    const lengths = speechOf(110);
    const pcm = wordsOf(lengths);
    const session = createPieceSession(workerLike(undefined, move), () => 0);
    pushAll(session, bytesOf(pcm));

    expect(await session.finish(pcm.byteLength, new AbortController().signal))
      .toBe(lengths.map(length => `w${Math.round(length / 1000)}`).join(' '));
  });

  it('a recording under 25 seconds is left to the single decode after stop', async () => {
    const pcm = wordsOf(speechOf(20));
    const decoder = workerLike();
    const session = createPieceSession(decoder, () => 0);
    pushAll(session, bytesOf(pcm));

    expect(await session.finish(pcm.byteLength, new AbortController().signal)).toBeNull();
    expect(decoder.calls).toBe(0);
  });

  it('a window whose decode fails hands the whole recording to the single decode', async () => {
    const pcm = wordsOf(speechOf(110));
    const decoder = workerLike(keep => {
      if (keep.from > 0) throw new Error('The worker stopped.');
      return undefined;
    });
    const session = createPieceSession(decoder, () => 0);
    pushAll(session, bytesOf(pcm));

    expect(await session.finish(pcm.byteLength, new AbortController().signal)).toBeNull();
  });

  it('cancelling stops the windows that are still waiting to decode', async () => {
    const pcm = wordsOf(speechOf(110));
    let release = (): void => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started = 0;
    let markStarted = (): void => {};
    const firstStarted = new Promise<void>(resolve => { markStarted = resolve; });
    const plain = workerLike();
    const gated: PieceDecoder = {
      async window(wav, keep, signal) {
        started++;
        markStarted();
        await gate;
        return plain.window(wav, keep, signal);
      },
      last: (wav, keep, prefix, signal) => plain.last(wav, keep, prefix, signal),
    };
    const session = createPieceSession(gated, () => 0);
    pushAll(session, bytesOf(pcm));

    // finish() is called while the session is alive; the first window is decoding and the rest are queued.
    const finishing = session.finish(pcm.byteLength, new AbortController().signal);
    await firstStarted;
    session.cancel();
    release();
    expect(await finishing).toBeNull();
    expect(started).toBe(1);
  });

  it('cancelling during the last window stops its decode and returns no text', async () => {
    const pcm = wordsOf(speechOf(110));
    let release = (): void => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let markLast = (_signal: AbortSignal): void => {};
    const lastStarted = new Promise<AbortSignal>(resolve => { markLast = resolve; });
    const plain = workerLike();
    const session = createPieceSession({
      window: (wav, keep, signal) => plain.window(wav, keep, signal),
      async last(wav, keep, prefix, signal) {
        markLast(signal);
        await gate;
        return plain.last(wav, keep, prefix, signal);
      },
    }, () => 0);
    pushAll(session, bytesOf(pcm));

    const finishing = session.finish(pcm.byteLength, new AbortController().signal);
    const signal = await lastStarted;
    session.cancel();
    expect(signal.aborted).toBe(true);
    release();
    expect(await finishing).toBeNull();
  });
});
