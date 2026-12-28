import { writeWavHeader } from './audio-spool';
import type { WindowReply, WordWindow } from './managed-local-decode';
import type { PieceSession } from './transcription';

/**
 * Decodes a Managed Local recording while it is captured, so stop waits for the last window, not the whole
 * recording (one decode of 3 minutes takes 37 s, and grows faster than length). Window k owns [start, end),
 * decoded with 8 s before and 3 s after, and keeps the words that start in its span; the worker re-decodes a
 * window that skipped speech. Once more than 25 s follow `start`, `end` is the centre of the quietest 200 ms
 * between 16 s and 22 s after it. The recording's pre-roll (its head) is judged once, at the first cut, and no
 * window covers it. A failed window, a cancel or a length mismatch ends the session; the caller then decodes the
 * whole recording once.
 */

const RATE = 16_000;
const LEFT = 8 * RATE, RIGHT = 3 * RATE, OWN = 16 * RATE, SEARCH = 6 * RATE;
const BLOCK = RATE / 5, STEP = RATE / 100; // the quiet block, searched every 10 ms
const CUT_AFTER = OWN + SEARCH + RIGHT;

export interface PieceDecoder {
  /** A window followed by another, as a WAV: its words, and where the next window starts (seconds into the WAV). */
  window(wav: Uint8Array<ArrayBuffer>, keep: WordWindow, signal: AbortSignal): Promise<WindowReply>;
  /** The last window: its words, after the text of the windows before it. */
  last(wav: Uint8Array<ArrayBuffer>, keep: WordWindow, prefix: string, signal: AbortSignal): Promise<string>;
}

export function createPieceSession(decoder: PieceDecoder, headOf: (pcm: Int16Array) => number): PieceSession {
  const abort = new AbortController();
  // store holds samples from `base` on: the window being filled and its left context.
  let store = new Int16Array(CUT_AFTER + RATE), base = 0, filled = 0;
  let total = 0, start = 0, dead = false; // samples pushed; first sample of the window being filled
  let head: number | null = null; // the pre-roll the recording starts with: no window covers it
  let floor = 0; // first sample a window may take as context
  let carried = 0; // absolute sample where the next window starts, as the last decoded window ended
  let chain: Promise<void> = Promise.resolve();
  const texts: string[] = [];

  const amplitude = (at: number) => store[at - base] / 32_768;
  // Ends the session and zeroes its audio; any window still queued or decoding is abandoned.
  const fail = () => {
    dead = true;
    abort.abort();
    store.fill(0);
    store = new Int16Array(0);
    texts.length = 0;
  };
  const wavOf = (samples: Int16Array): Uint8Array<ArrayBuffer> => {
    const wav = new Uint8Array(44 + samples.byteLength);
    writeWavHeader(new DataView(wav.buffer), samples.byteLength);
    wav.set(new Uint8Array(samples.buffer), 44);
    return wav;
  };

  const cut = () => {
    let end = start + OWN;
    let best = Infinity;
    // The earliest quietest block wins a tie; energy is summed in sample order.
    for (let at = start + OWN; at + BLOCK <= start + OWN + SEARCH; at += STEP) {
      let energy = 0;
      for (let i = at; i < at + BLOCK; i++) energy += amplitude(i) * amplitude(i);
      if (energy < best) { best = energy; end = at + BLOCK / 2; }
    }
    const from = Math.max(floor, start - LEFT);
    const wav = wavOf(store.slice(from - base, end + RIGHT - base));
    const index = texts.push('') - 1;
    // The chain is sequential, so the window starts where the previous one's end was, not where the cut was.
    chain = chain.then(async () => {
      if (dead) return;
      const reply = await decoder.window(wav, { from: (carried - from) / RATE, to: (end - from) / RATE }, abort.signal);
      carried = from + Math.round(reply.end * RATE);
      texts[index] = reply.text;
    }).catch(fail);
    start = end;
    const drop = Math.max(floor, start - LEFT) - base;
    store.copyWithin(0, drop, filled);
    filled -= drop;
    base += drop;
  };

  return {
    get head() {
      return dead ? null : head;
    },
    push(pcm) {
      if (dead) return;
      const samples = new Int16Array(pcm.slice().buffer);
      if (filled + samples.length > store.length) {
        const grown = new Int16Array(Math.max(store.length * 2, filled + samples.length));
        grown.set(store.subarray(0, filled));
        store = grown;
      }
      store.set(samples, filled);
      filled += samples.length;
      total += samples.length;
      if (head === null && total > CUT_AFTER) {
        // Judged once, on the audio so far; the windows start after the pre-roll, and its samples are dropped.
        head = headOf(store.subarray(0, filled));
        store.fill(0, 0, head);
        floor = start = carried = head;
      }
      while (!dead && head !== null && total - start > CUT_AFTER) cut();
    },
    async finish(recordingBytes, signal) {
      // No window was cut, or the audio is not what was pushed less the head: decode whole.
      if (dead || head === null || texts.length === 0 || recordingBytes !== (total - head) * 2) { fail(); return null; }
      // A recognition deadline or cancel also abandons the windows still queued behind the one decoding.
      signal.addEventListener('abort', fail, { once: true });
      await chain;
      if (dead || signal.aborted) return null;
      const from = Math.max(floor, start - LEFT);
      try {
        // This signal follows both a cancel() and the caller's signal.
        const text = await decoder.last(wavOf(store.slice(from - base, filled)), { from: (carried - from) / RATE, to: (total - from) / RATE },
          texts.filter(Boolean).join(' '), abort.signal);
        return abort.signal.aborted ? null : text;
      } catch {
        return null;
      } finally {
        fail();
      }
    },
    cancel: fail,
  };
}
