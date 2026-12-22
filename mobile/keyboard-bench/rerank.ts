// The neural candidate reranker: scores the decoder's own candidates for one word (a tap's literal
// first) from what the decoder said of each, how well its letters read as a word, and whether it
// belongs to the language of the words before it. One hidden layer of ReLU units, trained with
// softmax cross-entropy over the candidates (the target among them) by seeded mini-batch Adam.
// Scoring works in flat arrays it owns and builds no strings, so a decision costs about a microsecond.
import { backoffNats, wordIndex, type Model } from './hxtm';
import { indic } from './data';
import { mulberry32 } from './rerank-baseline';

/** A reading's text and cost, and its language-model cost when the decoder's isn't the model's. */
export type Candidate = [text: string, cost: number, lm?: number];
/** What the reranker reads of one word: `typed` for taps, the clause's words, and where it stands. */
export type Word = { candidates: Candidate[]; typed?: string; valid?: boolean; words: string[]; pos: number };

/** Each candidate's own inputs, in order. */
export const features = [
  'costOverBest', 'isLiteral', 'isValidLiteral', 'lm', 'unigram', 'length', 'isSplit', 'rank', 'unknown', 'pairSeen', 'spatial',
  'hi', 'mr', 'hiInContext', 'mrInContext', 'spelling', 'lengthChange', 'sameFirst', 'substitutions',
] as const;
/** Inputs of the whole decision, the same for each candidate, so a hidden unit sums them once. */
export const shared = ['contextHi', 'contextMr', 'contextWords', 'literalUnknown', 'literalSpelling', 'literalLM', 'previousUnknown', 'candidates'] as const;
const C = features.length, F = C + shared.length;
/** What a candidate is scored from: its own inputs, then the decision's. */
export const inputCount = F;
/** The most candidates a decision has: a tap's literal and three readings, or four swipes. */
const most = 4;
/** Words before this one that say which language is being typed. */
const contextLength = 4;
const unknownCost = 22, unknownValidCost = 15;

const letter = (text: string, i: number) => { const c = text.charCodeAt(i) - 96; return c > 0 && c < 27 ? c : 27; };

/** -ln P(letter | the two before) over the model's words, each weighed by the root of its
 * frequency: 28^3 costs, with 0 as a word's start and end. */
export function spellingCosts(model: Model) {
  const triples = new Float64Array(28 ** 3), pairs = new Float64Array(28 ** 2);
  model.words.forEach((w, at) => {
    const weight = Math.exp(-model.unigram[at] / 16);
    let a = 0, b = 0;
    for (let i = 0; i <= w.length; i++) {
      const c = i < w.length ? letter(w, i) : 0;
      triples[(a * 28 + b) * 28 + c] += weight; pairs[a * 28 + b] += weight;
      a = b; b = c;
    }
  });
  return Float32Array.from(triples, (n, i) => -Math.log((n + 0.002) / (pairs[Math.floor(i / 28)] + 0.056)));
}

/** Reads candidates' features from a typing model and its language table. */
export function reader(model: Model, languages: Int8Array) {
  const index = wordIndex(model), spelling = spellingCosts(model), L = indic.length;
  const x = new Float32Array(most * F);
  const lookup = (w: string | undefined) => (w === undefined ? -1 : index.get(w) ?? -1);
  const lm = (word: number, previous: number, unknown: number) => {
    if (word < 0) return unknown;
    const backoff = backoffNats + model.unigram[word] / 8;
    if (previous < 0) return backoff;
    const end = model.rows[previous + 1];
    let lo = model.rows[previous], hi = end;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (model.pairWords[mid] < word) lo = mid + 1; else hi = mid; }
    return lo < end && model.pairWords[lo] === word ? Math.min(model.pairCosts[lo] / 8, backoff) : backoff;
  };
  /** Mean cost of a letter of `text`, its end included. */
  const spell = (text: string) => {
    let a = 0, b = 0, sum = 0;
    for (let i = 0; i <= text.length; i++) { const c = i < text.length ? letter(text, i) : 0; sum += spelling[(a * 28 + b) * 28 + c]; a = b; b = c; }
    return sum / (text.length + 1);
  };
  /** Fills and returns the reader's own buffer: `candidates.length` rows, good until the next call. */
  return ({ candidates, typed, valid = false, words, pos }: Word) => {
    let contextHi = 0, contextMr = 0, known = 0, previous = -1;
    for (let i = Math.max(0, pos - contextLength); i < pos; i++) {
      previous = lookup(words[i]);
      if (previous < 0) continue;
      contextHi += languages[previous * L]; contextMr += languages[previous * L + 1]; known++;
    }
    if (known) { contextHi /= known * 127; contextMr /= known * 127; }
    let least = Infinity;
    for (const c of candidates) least = Math.min(least, c[1]);
    const lmWeight = typed === undefined ? 1 : 1.5;
    const literalUnknown = typed === undefined ? unknownCost : valid ? unknownValidCost : unknownCost;
    const literalWord = lookup(typed), literalLM = typed === undefined ? 0 : lm(literalWord, previous, literalUnknown);
    const literalSpelling = typed === undefined ? 0 : spell(typed);
    for (let k = 0; k < candidates.length; k++) {
      const [text, cost, own] = candidates[k], literal = typed !== undefined && k === 0, at = k * F;
      const space = text.indexOf(' '), split = space > 0;
      const word = lookup(split ? text.slice(0, space) : text), second = split ? lookup(text.slice(space + 1)) : -1;
      const unknown = literal ? literalUnknown : unknownCost;
      const cl = own ?? (literal ? literalLM : lm(word, previous, unknown) + (split ? lm(second, word, unknown) : 0));
      const unigram = word < 0 ? unknown : model.unigram[word] / 8;
      let hi = word < 0 ? 0 : languages[word * L] / 127, mr = word < 0 ? 0 : languages[word * L + 1] / 127;
      if (second >= 0) { hi = (hi + languages[second * L] / 127) / 2; mr = (mr + languages[second * L + 1] / 127) / 2; }
      let substitutions = 0;
      if (typed !== undefined && !literal && text.length === typed.length) for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) !== typed.charCodeAt(i)) substitutions++;
      x[at] = (cost - least) / 10; x[at + 1] = literal ? 1 : 0; x[at + 2] = literal && valid ? 1 : 0;
      x[at + 3] = cl / 10; x[at + 4] = unigram / 10; x[at + 5] = text.length / 10; x[at + 6] = split ? 1 : 0; x[at + 7] = k / 4;
      x[at + 8] = word < 0 ? 1 : 0; x[at + 9] = word >= 0 && cl < unigram + 0.9 ? 1 : 0; x[at + 10] = (cost - lmWeight * cl) / 10;
      x[at + 11] = hi; x[at + 12] = mr; x[at + 13] = hi * contextHi; x[at + 14] = mr * contextMr;
      x[at + 15] = literal ? literalSpelling : spell(text);
      x[at + 16] = typed === undefined ? 0 : (text.length - typed.length) / 4; x[at + 17] = typed !== undefined && text.charCodeAt(0) === typed.charCodeAt(0) ? 1 : 0;
      x[at + 18] = substitutions / 4;
      x[at + C] = contextHi; x[at + C + 1] = contextMr; x[at + C + 2] = known / 4; x[at + C + 3] = typed !== undefined && literalWord < 0 ? 1 : 0;
      x[at + C + 4] = literalSpelling; x[at + C + 5] = literalLM / 10; x[at + C + 6] = pos > 0 && previous < 0 ? 1 : 0; x[at + C + 7] = candidates.length / 4;
    }
    return x;
  };
}

/** `weights`: hidden x inputs, then hidden biases, then the output's weight for each hidden unit
 * and for each of a candidate's own inputs (a shared one moves every score alike). */
export type Net = { hidden: number; weights: Float32Array };

const work = new Float32Array(most * 64), common = new Float32Array(64);
/** Each of `count` candidates' scores into `out`, from their rows of `x` starting at `from`. */
export function score({ hidden, weights: w }: Net, x: Float32Array, count: number, out: Float32Array, from = 0) {
  const bias = hidden * F, last = bias + hidden, direct = last + hidden;
  for (let j = 0; j < hidden; j++) {
    let s = w[bias + j];
    for (let i = C, r = j * F; i < F; i++) s += w[r + i] * x[from + i];
    common[j] = s;
  }
  for (let k = 0; k < count; k++) {
    const at = from + k * F;
    let y = 0;
    for (let i = 0; i < C; i++) y += w[direct + i] * x[at + i];
    for (let j = 0; j < hidden; j++) {
      let s = common[j];
      for (let i = 0, r = j * F; i < C; i++) s += w[r + i] * x[at + i];
      if (s < 0) s = 0;
      work[k * hidden + j] = s;
      y += s * w[last + j];
    }
    out[k] = y;
  }
}

/** Decisions packed for training: decision i's candidates are rows `rows[i]` to `rows[i + 1]`. */
export type Decisions = { x: Float32Array; rows: Uint32Array; targets: Uint8Array };
export function pack(read: ReturnType<typeof reader>, decisions: Iterable<{ word: Word; target: number }>): Decisions {
  const chunks: Float32Array[] = [], rows = [0], targets: number[] = [];
  for (const { word, target } of decisions) {
    // Nothing to learn from one candidate, or when the word isn't among them.
    if (target < 0 || word.candidates.length < 2) continue;
    chunks.push(read(word).slice(0, word.candidates.length * F));
    rows.push(rows[rows.length - 1] + word.candidates.length); targets.push(target);
  }
  const x = new Float32Array(rows[rows.length - 1] * F);
  chunks.forEach((c, i) => x.set(c, rows[i] * F));
  return { x, rows: Uint32Array.from(rows), targets: Uint8Array.from(targets) };
}

export type Training = { hidden: number; epochs: number; rate: number; batch: number; seed: number };
export const training: Training = { hidden: 32, epochs: 6, rate: 0.003, batch: 64, seed: 1 };

export function fit(sets: Decisions[], { hidden, epochs, rate, batch, seed }: Training = training): Net {
  const rand = mulberry32(seed), size = hidden * (F + 2) + C;
  const bias = hidden * F, last = bias + hidden, direct = last + hidden;
  const normal = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  const w = new Float32Array(size);
  for (let i = 0; i < bias; i++) w[i] = normal() / Math.sqrt(F);
  for (let j = 0; j < hidden; j++) w[last + j] = normal() * 0.2;
  const net: Net = { hidden, weights: w };
  const starts = [0];
  for (const s of sets) starts.push(starts[starts.length - 1] + s.targets.length);
  const order = Uint32Array.from({ length: starts[sets.length] }, (_, i) => i);
  const y = new Float32Array(most), g = new Float64Array(size), m = new Float64Array(size), v = new Float64Array(size);
  const steps = Math.ceil(order.length / batch) * epochs;
  let step = 0;
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)), t = order[i]; order[i] = order[j]; order[j] = t; }
    for (let from = 0; from < order.length; from += batch) {
      const to = Math.min(order.length, from + batch);
      g.fill(0);
      for (let q = from; q < to; q++) {
        let s = 0;
        while (order[q] >= starts[s + 1]) s++;
        const { x, rows, targets } = sets[s], i = order[q] - starts[s], count = rows[i + 1] - rows[i];
        score(net, x, count, y, rows[i] * F);
        let top = -Infinity, sum = 0;
        for (let k = 0; k < count; k++) top = Math.max(top, y[k]);
        for (let k = 0; k < count; k++) sum += Math.exp(y[k] - top);
        for (let k = 0; k < count; k++) {
          const d = Math.exp(y[k] - top) / sum - (k === targets[i] ? 1 : 0), at = (rows[i] + k) * F;
          for (let j = 0; j < hidden; j++) {
            const h = work[k * hidden + j];
            if (h <= 0) continue;
            const dh = d * w[last + j];
            g[last + j] += d * h; g[bias + j] += dh;
            for (let n = 0, r = j * F; n < F; n++) g[r + n] += dh * x[at + n];
          }
          for (let n = 0; n < C; n++) g[direct + n] += d * x[at + n];
        }
      }
      step++;
      // Adam, its rate falling to nothing along a cosine.
      const r = (rate / 2) * (1 + Math.cos((Math.PI * step) / steps)), c1 = 1 - 0.9 ** step, c2 = 1 - 0.999 ** step;
      for (let p = 0; p < size; p++) {
        const d = g[p] / (to - from);
        m[p] = 0.9 * m[p] + 0.1 * d; v[p] = 0.999 * v[p] + 0.001 * d * d;
        w[p] -= (r * (m[p] / c1)) / (Math.sqrt(v[p] / c2) + 1e-8);
      }
    }
  }
  return net;
}

/** What a tapped word becomes: its best reading when that beats the literal by `threshold`. */
export function tapReranker(read: ReturnType<typeof reader>, net: Net, threshold: number) {
  const y = new Float32Array(most);
  return (word: Word) => {
    const n = word.candidates.length;
    if (n < 2) return word.typed!;
    score(net, read(word), n, y);
    let best = 1;
    for (let k = 2; k < n; k++) if (y[k] > y[best]) best = k;
    return y[best] - y[0] > threshold ? word.candidates[best][0] : word.typed!;
  };
}

/** A swipe's candidates, best first. */
export function swipeReranker(read: ReturnType<typeof reader>, net: Net) {
  const y = new Float32Array(most);
  return (word: Word) => {
    const { candidates } = word;
    if (candidates.length < 2) return candidates.map(([t]) => t);
    score(net, read(word), candidates.length, y);
    return candidates.map((_, k) => k).sort((a, b) => y[b] - y[a]).map((k) => candidates[k][0]);
  };
}
