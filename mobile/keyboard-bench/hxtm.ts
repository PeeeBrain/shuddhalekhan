// Reads and writes the keyboard's `.typingmodel` files (HXTM v3), the format `TypingDecoderModel`
// in `targets/transcript-keyboard/Typing/TypingDecoder.swift` memory-maps. The writer follows Hex's
// `ios/scripts/build-typing-model.py` (MIT, anomalyco/hex at f38e9fc): codes by scalar, words
// sorted by code bytes, costs as -ln(p) in eighths of a nat clamped to 255, and the pairs that
// tell the most over the unigram kept until the file reaches its byte budget.

export type Letter = { scalar: number; code: number; base: number };

export type Model = {
  language: string;
  letters: Letter[];
  /** Sorted by code bytes, as the decoder bisects them. */
  words: string[];
  /** -ln P(word) in eighths of a nat. */
  unigram: Uint8Array;
  /** Pair i of word a is `pairWords[rows[a] + i]`, its -ln P(b | a) `pairCosts[...]`. */
  rows: Uint32Array;
  pairWords: Uint32Array;
  pairCosts: Uint8Array;
};

/** The stock model's budget: Hex's MAX_BYTES, which every candidate here keeps to. */
export const maxBytes = 3_600_000;
/** The decoder's backoff to the unigram, -ln 0.4 rounded as the Swift code has it. */
export const backoffNats = 0.92;

export const costByte = (p: number) => Math.max(0, Math.min(255, Math.round(-Math.log(Math.max(p, 1e-30)) * 8)));

export function read(bytes: Uint8Array): Model {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (at: number) => view.getUint32(at, true);
  if (u32(0) !== 0x4d54_5848 || u32(4) !== 3) throw new Error('not an HXTM v3 model');
  const [words, pairs, blob, alphabet] = [u32(8), u32(12), u32(16), u32(20)];
  const language = new TextDecoder().decode(bytes.subarray(24, 28)).replace(/\0+$/, '');
  const letters: Letter[] = [];
  for (let i = 0; i < alphabet; i++) {
    const at = 28 + 8 * i;
    letters.push({ scalar: u32(at), code: bytes[at + 4], base: bytes[at + 5] });
  }
  const characters: string[] = [];
  for (const l of letters) characters[l.code] = String.fromCodePoint(l.scalar);
  const offsetsAt = 28 + 8 * alphabet;
  const unigramAt = offsetsAt + 4 * (words + 1);
  const rowsAt = unigramAt + words + ((4 - ((unigramAt + words) % 4)) % 4);
  const pairWordsAt = rowsAt + 4 * (words + 1);
  const pairCostsAt = pairWordsAt + 4 * pairs;
  const blobAt = pairCostsAt + pairs;
  if (blobAt + blob !== bytes.byteLength) throw new Error('HXTM sections do not add up to the file size');
  const list: string[] = [];
  for (let i = 0; i < words; i++) {
    let text = '';
    for (let b = blobAt + u32(offsetsAt + 4 * i); b < blobAt + u32(offsetsAt + 4 * (i + 1)); b++) text += characters[bytes[b]];
    list.push(text);
  }
  const u32s = (at: number, count: number) => {
    const out = new Uint32Array(count);
    for (let i = 0; i < count; i++) out[i] = u32(at + 4 * i);
    return out;
  };
  return {
    language, letters, words: list,
    unigram: bytes.slice(unigramAt, unigramAt + words),
    rows: u32s(rowsAt, words + 1),
    pairWords: u32s(pairWordsAt, pairs),
    pairCosts: bytes.slice(pairCostsAt, pairCostsAt + pairs),
  };
}

export function write(model: Model): Uint8Array {
  const code = new Map(model.letters.map((l) => [String.fromCodePoint(l.scalar), l.code]));
  const encoded = model.words.map((w) => Uint8Array.from([...w].map((c) => code.get(c)!)));
  const blob = encoded.reduce((n, e) => n + e.length, 0);
  const n = model.words.length;
  const pairs = model.pairWords.length;
  const unigramAt = 28 + 8 * model.letters.length + 4 * (n + 1);
  const pad = (4 - ((unigramAt + n) % 4)) % 4;
  const size = unigramAt + n + pad + 4 * (n + 1) + 5 * pairs + blob;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  const put32 = (v: number) => { view.setUint32(at, v, true); at += 4; };
  out.set(new TextEncoder().encode('HXTM'), 0); at = 4;
  for (const v of [3, n, pairs, blob, model.letters.length]) put32(v);
  out.set(new TextEncoder().encode(model.language).subarray(0, 4), at); at += 4;
  for (const l of model.letters) { put32(l.scalar); out[at] = l.code; out[at + 1] = l.base; at += 4; }
  let offset = 0;
  put32(0);
  for (const e of encoded) put32((offset += e.length));
  out.set(model.unigram, at); at += n + pad;
  for (const r of model.rows) put32(r);
  for (const w of model.pairWords) put32(w);
  out.set(model.pairCosts, at); at += pairs;
  for (const e of encoded) { out.set(e, at); at += e.length; }
  return out;
}

/** Index of each word, for the builders and the rerankers' language-model features. */
export const wordIndex = (model: Model) => new Map(model.words.map((w, i) => [w, i]));

/** -ln P(b | a) in nats as the decoder reads it: the stored pair, else the unigram plus the backoff. */
export function lmCost(model: Model, index: Map<string, number>, word: string, previous?: string): number | undefined {
  const b = index.get(word);
  if (b === undefined) return undefined;
  const backoff = backoffNats + model.unigram[b] / 8;
  const a = previous === undefined ? undefined : index.get(previous);
  if (a === undefined) return backoff;
  let lo = model.rows[a];
  let hi = model.rows[a + 1];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (model.pairWords[mid] < b) lo = mid + 1; else hi = mid;
  }
  return lo < model.rows[a + 1] && model.pairWords[lo] === b ? Math.min(model.pairCosts[lo] / 8, backoff) : backoff;
}

/**
 * A model of `words` (word -> probability) and `pairs` ("a b" -> P(b | a)) within `budget`
 * bytes: Hex's pair selection, count x ln(P(b | a) / (0.4 P(b))) with the count as the joint
 * probability, best first, as many as fit.
 */
export function build(language: string, words: Map<string, number>, pairs: Map<string, number>, budget = maxBytes): Model {
  const scalars = [...new Set([...words.keys()].flatMap((w) => [...w].map((c) => c.codePointAt(0)!)))].sort((a, b) => a - b);
  const code = new Map(scalars.map((s, i) => [String.fromCodePoint(s), i + 1]));
  const letters = scalars.map((s, i) => {
    const base = code.get(String.fromCodePoint(s).normalize('NFD')[0]) ?? i + 1;
    return { scalar: s, code: i + 1, base };
  });
  const keys = new Map([...words.keys()].map((w) => [w, [...w].map((c) => String.fromCharCode(code.get(c)!)).join('')]));
  const sorted = [...words.keys()].sort((a, b) => (keys.get(a)! < keys.get(b)! ? -1 : keys.get(a)! > keys.get(b)! ? 1 : 0));
  const index = new Map(sorted.map((w, i) => [w, i]));
  const blob = sorted.reduce((n, w) => n + [...w].length, 0);
  const fixed = 28 + 8 * letters.length + 4 * (sorted.length + 1) + sorted.length + 3 + 4 * (sorted.length + 1) + blob;
  const room = Math.max(0, Math.floor((budget - fixed) / 5));
  const scored: { gain: number; a: number; b: number; p: number }[] = [];
  for (const [pair, p] of pairs) {
    const [first, second] = pair.split(' ');
    const a = index.get(first);
    const b = index.get(second);
    if (a === undefined || b === undefined) continue;
    const gain = words.get(first)! * p * Math.log(p / (0.4 * words.get(second)!));
    if (gain > 0) scored.push({ gain, a, b, p: Math.min(p, 1) });
  }
  scored.sort((x, y) => y.gain - x.gain);
  const kept = scored.slice(0, room).sort((x, y) => x.a - y.a || x.b - y.b);
  const rows = new Uint32Array(sorted.length + 1);
  for (const { a } of kept) rows[a + 1]++;
  for (let i = 0; i < sorted.length; i++) rows[i + 1] += rows[i];
  return {
    language, letters, words: sorted,
    unigram: Uint8Array.from(sorted, (w) => costByte(words.get(w)!)),
    rows,
    pairWords: Uint32Array.from(kept, (k) => k.b),
    pairCosts: Uint8Array.from(kept, (k) => costByte(k.p)),
  };
}

/** Bytes the model's file takes. */
export const size = (m: Model) => write(m).byteLength;
