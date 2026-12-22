// The multilingual typing model: English, romanized Hindi and romanized Marathi in one HXTM file
// of the stock model's size, and a table of how much more each word belongs to Hindi or Marathi
// than to English, which the reranker reads. Its Hindi and Marathi come mostly from Dakshina's
// native-script Wikipedia, whose counts are spread over the ways annotators romanized each word.
import { readFileSync } from 'node:fs';
import { count } from './build';
import { dakshinaAligned, dakshinaLexicon, dakshinaSentences, dakshinaWikipedia, indic, marathiWeb, oasstTurns, stockModel, type Indic, type NativeCounts, type Sentence } from './data';
import { speller, train as learnSpelling } from './spell';
import { backoffNats, build, lmCost, maxBytes, read, wordIndex, type Model } from './hxtm';

export type Options = {
  /** Shares of the mixture; stock Google Books English keeps the rest. */
  english: number; hi: number; mr: number;
  /** Share of a romanized language that its Wikipedia counts have, beside its sentences and lexicon. */
  wikipedia: number;
  /** The commonest words kept. A swipe searches them all, so this sets its speed: at 60,000 no
   * slower than stock (which has 86,247), at 84,000 a tenth slower at the median. */
  words: number;
  /** Share of Marathi that web text's counts have, taken from its Wikipedia's. */
  web: number;
  /** Marathi's commonest words kept whatever their rank among all: it inflects most of its words,
   * so its vocabulary is long. */
  marathi: number;
};
/** Chosen on validation sentences (see README). */
export const chosen: Options = { english: 0.5, hi: 0.06, mr: 0.06, wikipedia: 0.5, words: 60_000, web: 0.15, marathi: 90_000 };

type Spell = ReturnType<typeof speller>;
export type Texts = { english: Sentence[]; romanized: Record<Indic, { sentences: Sentence[]; lexicon: [string, string, number][]; wikipedia: NativeCounts; spell: Spell }>; web: NativeCounts };
export async function texts(): Promise<Texts> {
  const romanized = {} as Texts['romanized'];
  for (const lang of indic) {
    const lexicon = await dakshinaLexicon(lang), once = speller(learnSpelling(lexicon)), known = new Map<string, [string, number][]>();
    const spell: Spell = (w) => { let s = known.get(w); if (!s) known.set(w, (s = once(w))); return s; };
    romanized[lang] = { sentences: await dakshinaSentences(lang), lexicon, wikipedia: await dakshinaWikipedia(lang), spell };
  }
  return { english: await oasstTurns(), romanized, web: await marathiWeb() };
}

type Source = { weight: number; word: (w: string) => number; pair: (key: string, head: string) => number | undefined; pairs: Iterable<string>; vocabulary: string[] };
type Table = { words: Map<string, number>; heads: Map<string, number>; pairs: Map<string, number>; total: number };
const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);

function source(weight: number, c: Table, minWord: number, minPair: number): Source {
  return {
    weight,
    word: (w) => (c.words.get(w) ?? 0) / c.total,
    pair: (key, head) => { const n = c.pairs.get(key) ?? 0; return n >= minPair ? n / c.heads.get(head)! : undefined; },
    pairs: c.pairs.keys(),
    vocabulary: [...c.words].filter(([w, n]) => n >= minWord && w.length >= 2).map(([w]) => w),
  };
}

const guessed = 2;
/** Native counts as expected counts of romanized words, each native word's count spread over its
 * spellings (up to eight) by how often annotators wrote them, with the learned speller's own
 *guess counting as `guessed` votes; it alone spells a word no annotator did. */
function romanize(native: NativeCounts, spelled: Iterable<[string, string, number]>, spell: Spell): Table {
  const votes = new Map<string, Map<string, number>>();
  for (const [word, roman, n] of spelled) {
    let m = votes.get(word);
    if (!m) votes.set(word, (m = new Map()));
    add(m, roman, n);
  }
  const spellings = new Map<string, [string, number][]>();
  for (const word of native.words.keys()) {
    const m = new Map(votes.get(word));
    for (const [r, p] of spell(word)) add(m, r, p * guessed);
    const all = [...m.values()].reduce((a, b) => a + b, 0);
    const kept = [...m].filter(([, n]) => n / all >= 0.03).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const sum = kept.reduce((a, [, n]) => a + n, 0);
    spellings.set(word, kept.map(([r, n]) => [r, n / sum]));
  }
  const words = new Map<string, number>(), pairs = new Map<string, number>();
  let total = 0;
  for (const [word, n] of native.words) {
    total += n;
    for (const [r, p] of spellings.get(word) ?? []) add(words, r, n * p);
  }
  for (const [pair, n] of native.pairs) {
    const [a, b] = pair.split(' ');
    for (const [r, p] of spellings.get(a) ?? []) for (const [s, q] of spellings.get(b) ?? []) if (n * p * q >= 1) add(pairs, `${r} ${s}`, n * p * q);
  }
  return { words, heads: words, pairs, total };
}

/**
 * P(w) is the sources' weighted sum. P(b | a) weighs each source by its share of `a` too, so
 * what follows a Hindi word is read from the Hindi counts and not diluted by English ones. Leaves
 * out train sentences of `withoutFold`, for the reranker's cross-fitting.
 */
export async function multilingual(t: Texts, o: Options, withoutFold?: number): Promise<{ model: Model; languages: Int8Array }> {
  const train = (xs: Sentence[]) => xs.filter((s) => s.split === 'train' && s.fold !== withoutFold);
  const stock = read(new Uint8Array(readFileSync(stockModel))), stockIndex = wordIndex(stock);
  const stockWord = (w: string) => { const i = stockIndex.get(w); return i === undefined ? 0 : Math.exp(-stock.unigram[i] / 8); };
  const stockSource: Source = {
    weight: 1 - o.english - o.hi - o.mr,
    word: stockWord,
    pair: (key, head) => {
      const b = key.slice(head.length + 1), i = stockIndex.get(b);
      if (i === undefined || !stockIndex.has(head)) return undefined;
      const cost = lmCost(stock, stockIndex, b, head)!;
      return cost < backoffNats + stock.unigram[i] / 8 ? Math.exp(-cost) : undefined;
    },
    pairs: stock.words.flatMap((a, i) => Array.from(stock.pairWords.subarray(stock.rows[i], stock.rows[i + 1]), (b) => `${a} ${stock.words[b]}`)),
    vocabulary: stock.words,
  };
  const english = [stockSource, source(o.english, count(train(t.english)), 3, 2)];
  const romanized: Record<string, Source[]> = {};
  for (const lang of indic) {
    const { sentences, lexicon, wikipedia, spell } = t.romanized[lang];
    const text = train(sentences), counts = count(text);
    // The lexicon's spellings join the sentences' counts as words with the annotators' votes.
    for (const [, w, n] of lexicon) { add(counts.words, w, n); counts.total += n; }
    const aligned = (await dakshinaAligned(lang, text)).map(([n, r]) => [n, r, 1] as [string, string, number]);
    const spelled = [...lexicon, ...aligned];
    const web = lang === 'mr' ? o.web : 0;
    romanized[lang] = [source(o[lang] * (1 - o.wikipedia), counts, 3, 2), source(o[lang] * (o.wikipedia - web), romanize(wikipedia, spelled, spell), 5, 2)];
    if (web) romanized[lang].push(source(o[lang] * web, romanize(t.web, spelled, spell), 5, 2));
  }
  const all = [...english, ...Object.values(romanized).flat()].filter((s) => s.weight > 0);

  let words = new Map<string, number>();
  for (const w of new Set(all.flatMap((s) => s.vocabulary))) words.set(w, all.reduce((n, s) => n + s.weight * s.word(w), 0));
  const marathi = new Set([...words.keys()].map((w) => [w, romanized.mr.reduce((n, s) => n + s.weight * s.word(w), 0)] as const)
    .filter(([w, p]) => p > 0 && w.length >= 2).sort((a, b) => b[1] - a[1]).slice(0, o.marathi).map(([w]) => w));
  words = new Map([...words].sort((a, b) => b[1] - a[1]).filter(([w], rank) => rank < o.words || marathi.has(w) || w.includes("'") || w.length < 2));

  const shares = new Map<string, number[]>();
  const pairs = new Map<string, number>();
  for (const s of all) for (const key of s.pairs) {
    const [a, b] = key.split(' ');
    if (pairs.has(key) || !words.has(a) || !words.has(b)) continue;
    let share = shares.get(a);
    if (!share) {
      const joint = all.map((x) => x.weight * (x.word(a) + 1e-8)), sum = joint.reduce((m, n) => m + n, 0);
      shares.set(a, (share = joint.map((n) => n / sum)));
    }
    const listed = all.map((x) => x.pair(key, a));
    if (listed.every((p) => p === undefined)) continue;
    pairs.set(key, all.reduce((n, x, i) => n + share[i] * (listed[i] ?? 0.4 * x.word(b)), 0));
  }
  const model = build('en', words, pairs, maxBytes);

  // ln P(w | language) - ln P(w | English), over 8 and clamped to one, in 127ths.
  const mean = (sources: Source[], w: string) => sources.reduce((n, s) => n + s.weight * s.word(w), 0) / sources.reduce((n, s) => n + s.weight, 0);
  const languages = Int8Array.from(model.words.flatMap((w) => indic.map((lang) =>
    Math.round(127 * Math.max(-1, Math.min(1, Math.log((mean(romanized[lang], w) + 1e-7) / (mean(english, w) + 1e-7)) / 8))))));
  return { model, languages };
}
