// Builds the experimental models: the stock Google Books model mixed with conversational counts,
// in the same HXTM v3 format and byte budget, so the keyboard's decoders read them unchanged;
// and a pruned trigram the rerankers use beside them. Mixture weights are chosen on dev
// sentences only. Writes into <cache>/out; nothing here touches the keyboard's bundle.
//
//     bun mobile/keyboard-bench/build.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { cache, dakshinaSentences, dakshinaVariants, folds, indicCorp, oasstTurns, sources, splitFingerprint, stockModel, tokenize, variantsFingerprint, verifyStockProvenance, type Sentence } from './data';
import { chosen, multilingual, texts } from './multilingual';
import { backoffNats, build, lmCost, maxBytes, read, size, wordIndex, write, type Model } from './hxtm';

export const out = join(cache, 'out');
/** A word nothing knows costs this (-ln p), as the decoder's `unknownCost`. */
const unknownCost = 22;

/** `words` may gain lexicon votes; `heads` stays the running text's counts, which pairs divide by. */
type Counts = { words: Map<string, number>; heads: Map<string, number>; pairs: Map<string, number>; triples: Map<string, number>; total: number };

export function count(sentences: Sentence[]): Counts {
  const c: Counts = { words: new Map(), heads: new Map(), pairs: new Map(), triples: new Map(), total: 0 };
  const add = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
  for (const s of sentences) {
    for (const clause of tokenize(s.text)) {
      clause.forEach((w, i) => {
        add(c.words, w); add(c.heads, w); c.total++;
        if (i > 0) add(c.pairs, `${clause[i - 1]} ${w}`);
        if (i > 1) add(c.triples, `${clause[i - 2]} ${clause[i - 1]} ${w}`);
      });
    }
  }
  return c;
}

/** A source's word and pair probabilities, as the mixture reads them. */
type Component = { word: (w: string) => number; pair: (a: string, b: string) => number | undefined };

function stockComponent(m: Model): Component {
  const index = wordIndex(m);
  return {
    word: (w) => { const i = index.get(w); return i === undefined ? 0 : Math.exp(-m.unigram[i] / 8); },
    pair: (a, b) => {
      const ia = index.get(a), ib = index.get(b);
      if (ia === undefined || ib === undefined) return undefined;
      const cost = lmCost(m, index, b, a)!;
      return cost < backoffNats + m.unigram[ib] / 8 ? Math.exp(-cost) : undefined;
    },
  };
}

function corpusComponent(c: Counts, minPair: number): Component {
  return {
    word: (w) => (c.words.get(w) ?? 0) / c.total,
    pair: (a, b) => { const n = c.pairs.get(`${a} ${b}`) ?? 0; return n >= minPair ? n / c.heads.get(a)! : undefined; },
  };
}

/** Words a corpus adds to the stock vocabulary: seen `min` times or more, letters and apostrophes only. */
const newWords = (words: Map<string, number>, min: number, stock: Set<string>) =>
  [...words].filter(([w, n]) => n >= min && w.length >= 2 && !stock.has(w)).map(([w]) => w);

/**
 * The stock model mixed with `parts` (weight each; stock keeps the rest): P(w) and P(b | a) are
 * weighted sums, each part backing off to 0.4 P(b) where it lacks the pair, as the decoder does.
 */
function mix(stock: Model, parts: { weight: number; component: Component; counts?: Counts; extra: string[] }[]): Model {
  const s = stockComponent(stock);
  const ws = 1 - parts.reduce((n, p) => n + p.weight, 0);
  const vocab = new Set([...stock.words, ...parts.flatMap((p) => p.extra)]);
  const words = new Map<string, number>();
  for (const w of vocab) words.set(w, ws * s.word(w) + parts.reduce((n, p) => n + p.weight * p.component.word(w), 0));
  const candidates = new Set<string>();
  for (let a = 0; a < stock.words.length; a++) {
    for (let k = stock.rows[a]; k < stock.rows[a + 1]; k++) candidates.add(`${stock.words[a]} ${stock.words[stock.pairWords[k]]}`);
  }
  for (const p of parts) for (const k of p.counts?.pairs.keys() ?? []) candidates.add(k);
  const pairs = new Map<string, number>();
  for (const k of candidates) {
    const [a, b] = k.split(' ');
    if (!vocab.has(a) || !vocab.has(b)) continue;
    const listed = [s.pair(a, b), ...parts.map((p) => p.component.pair(a, b))];
    if (listed.every((p) => p === undefined)) continue;
    const pab = ws * (listed[0] ?? 0.4 * s.word(b))
      + parts.reduce((n, p, i) => n + p.weight * (listed[i + 1] ?? 0.4 * p.component.word(b)), 0);
    pairs.set(k, pab);
  }
  return build('en', words, pairs, maxBytes);
}

/**
 * Mean decoder LM cost: -ln P(word | word before) as the decoder reads it from quantised costs
 * and backoff, unknown words 22. Not a cross-entropy: those costs are not normalised (with no
 * word before, the decoder adds its backoff to stock's unigrams, whose probabilities then sum to
 * about 0.37). It compares models on the decoder's own terms.
 */
export function meanCost(m: Model, sentences: Sentence[], index = wordIndex(m)) {
  let sum = 0, n = 0;
  for (const s of sentences) for (const clause of tokenize(s.text)) clause.forEach((w, i) => {
    sum += lmCost(m, index, w, i > 0 ? clause[i - 1] : undefined) ?? unknownCost; n++;
  });
  return sum / n;
}

/** P(c | a b) for triples seen `min` times or more: the pruned trigram the rerankers read. */
function trigram(c: Counts, min: number) {
  const lines: string[] = [];
  for (const [k, n] of c.triples) {
    if (n < min) continue;
    const [a, b] = k.split(' ');
    lines.push(`${k}\t${(n / c.pairs.get(`${a} ${b}`)!).toPrecision(4)}`);
  }
  lines.sort();
  return lines;
}

export const by = (xs: Sentence[], split: Sentence['split']) => xs.filter((x) => x.split === split);

/** The built artifacts, which build.json fingerprints and the bench checks before scoring. */
export const artifacts = ['conversational.typingmodel', 'conversational-hinglish.typingmodel', 'trigram.tsv', ...['multilingual', ...Array.from({ length: folds }, (_, k) => `fold-${k}`)].flatMap((m) => [`${m}.typingmodel`, `${m}.languages`])];
export const sha256File = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

async function main() {
  await verifyStockProvenance();
  mkdirSync(out, { recursive: true });
  const stock = read(new Uint8Array(readFileSync(stockModel)));
  const stockWords = new Set(stock.words);
  const oasst = await oasstTurns();
  const dakshina = await dakshinaSentences();
  const variants = await dakshinaVariants();
  const oasstCounts = count(by(oasst, 'train'));
  const dakshinaCounts = count(by(dakshina, 'train'));
  // The lexicon's spellings join the sentences' counts as words with the annotators' votes.
  for (const [w, n] of variants) { dakshinaCounts.words.set(w, (dakshinaCounts.words.get(w) ?? 0) + n); dakshinaCounts.total += n; }
  const report: Record<string, unknown> = { stock: { bytes: size(stock), words: stock.words.length, pairs: stock.pairWords.length } };
  const dev = { english: by(oasst, 'dev'), hinglish: by(dakshina, 'dev') };
  const score = (m: Model) => ({ english: meanCost(m, dev.english), hinglish: meanCost(m, dev.hinglish) });
  report.stockDev = score(stock);

  const oasstPart = (weight: number) => ({ weight, component: corpusComponent(oasstCounts, 2), counts: oasstCounts, extra: newWords(oasstCounts.words, 3, stockWords) });
  const dakshinaPart = (weight: number) => ({ weight, component: corpusComponent(dakshinaCounts, 2), counts: dakshinaCounts, extra: newWords(dakshinaCounts.words, 3, stockWords) });

  // Conversational English: the oasst weight with the lowest English dev mean cost.
  let best: { weight: number; model: Model; dev: ReturnType<typeof score> } | undefined;
  const tried: unknown[] = [];
  for (const weight of [0.1, 0.2, 0.3, 0.5, 0.7]) {
    const model = mix(stock, [oasstPart(weight)]);
    const d = score(model);
    tried.push({ weight, ...d });
    if (!best || d.english < best.dev.english) best = { weight, model, dev: d };
  }
  writeFileSync(join(out, 'conversational.typingmodel'), write(best!.model));
  report.conversational = { tried, chosen: best!.weight, dev: best!.dev, bytes: size(best!.model), words: best!.model.words.length, pairs: best!.model.pairWords.length };

  // Conversational English and romanized Hindi: the oasst weight as chosen, then the Dakshina
  // weight with the lowest sum of the two dev sets' mean costs.
  let both: typeof best;
  const triedBoth: unknown[] = [];
  for (const weight of [0.05, 0.1, 0.2, 0.3]) {
    const model = mix(stock, [oasstPart(best!.weight), dakshinaPart(weight)]);
    const d = score(model);
    triedBoth.push({ weight, ...d });
    if (!both || d.english + d.hinglish < both.dev.english + both.dev.hinglish) both = { weight, model, dev: d };
  }
  writeFileSync(join(out, 'conversational-hinglish.typingmodel'), write(both!.model));
  report.conversationalHinglish = { tried: triedBoth, oasst: best!.weight, chosen: both!.weight, dev: both!.dev, bytes: size(both!.model), words: both!.model.words.length, pairs: both!.model.pairWords.length };

  // English, Hindi and Marathi; and for the reranker's training the same without each fold of the
  // train sentences, so the decoder reads that fold as text its model never saw.
  const t = await texts();
  for (const [name, fold] of [['multilingual', undefined], ...Array.from({ length: folds }, (_, k) => [`fold-${k}`, k] as const)] as const) {
    const { model, languages } = await multilingual(t, chosen, fold);
    writeFileSync(join(out, `${name}.typingmodel`), write(model));
    writeFileSync(join(out, `${name}.languages`), languages);
    if (fold === undefined) report.multilingual = { options: chosen, dev: { ...score(model), marathi: meanCost(model, by(t.romanized.mr.sentences, 'dev')) }, bytes: size(model), words: model.words.length, pairs: model.pairWords.length };
  }

  // The pruned trigram over both training corpora, at most one entry per triple seen twice.
  const all = count([...by(oasst, 'train'), ...by(dakshina, 'train')]);
  const tri = trigram(all, 2);
  writeFileSync(join(out, 'trigram.tsv'), tri.join('\n') + '\n');
  // As a model file would store it: two u32 words of context, a u32 word and a u8 cost.
  report.trigram = { entries: tri.length, tsvBytes: Buffer.byteLength(tri.join('\n') + '\n'), packedBytesEstimate: tri.length * 13, minCount: 2 };
  // What each artifact is made from, so its licences travel with it.
  const stockLineage = `${sources.hexEnglish.url} (${sources.hexEnglish.licence})`;
  const oasstSource = `${sources.oasst1.url} train split (${sources.oasst1.licence})`;
  const dakshinaSource = `${sources.dakshina.url} hi dev-file train split and train lexicon (${sources.dakshina.licence})`;
  report.sources = {
    'conversational.typingmodel': [stockLineage, oasstSource],
    'conversational-hinglish.typingmodel': [stockLineage, oasstSource, dakshinaSource],
    'multilingual.typingmodel, multilingual.languages, fold-*': [stockLineage, oasstSource, `${sources.dakshina.url} hi and mr dev-file train split, train lexicon and native Wikipedia train part (${sources.dakshina.licence})`, `${indicCorp.url}, six stretches (${indicCorp.licence})`],
    'trigram.tsv': [oasstSource, `${sources.dakshina.url} hi dev-file train split (${sources.dakshina.licence})`],
  };
  // What the bench checks: the split these were built from, and the files themselves.
  report.splits = { oasst: splitFingerprint(oasst), dakshina: splitFingerprint(dakshina), marathi: splitFingerprint(t.romanized.mr.sentences), variants: variantsFingerprint(variants) };
  report.artifacts = Object.fromEntries(artifacts.map((a) => [a, sha256File(join(out, a))]));
  report.stock = sha256File(stockModel);
  writeFileSync(join(out, 'build.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

if (import.meta.main) await main();
