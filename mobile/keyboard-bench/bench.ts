// Runs the benchmark: writes the held-out sentences, has the Swift harness (the keyboard's own
// decoders) read synthetic taps and swipes of them with each model, scores what it decided,
// fits the baseline rerankers on dev sentences only, runs the multilingual model's reranker as
// train.ts left it, and writes <cache>/out/report.md.
//
//     cd mobile/keyboard-bench && bun build.ts && bun train.ts && bun bench.ts
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { artifacts, by, meanCost, out, sha256File } from './build';
import { curated, dakshinaSentences, dakshinaVariants, oasstTurns, splitFingerprint, stockModel, tokenize, variantsFingerprint, verifyStockProvenance, type Sentence } from './data';
import { lmCost, read, wordIndex, type Model } from './hxtm';
import { fit, mulberry32, score, type Instance } from './rerank-baseline';
import { swipeReranker, tapReranker } from './rerank';
import { buildHarness, loadModel, loadReranker, wordOf, type Raw } from './train';

const models = {
  stock: stockModel,
  conversational: join(out, 'conversational.typingmodel'),
  'conversational-hinglish': join(out, 'conversational-hinglish.typingmodel'),
  multilingual: join(out, 'multilingual.typingmodel'),
};
type ModelName = keyof typeof models;
/**
 * Mode, noise, and what says a typed literal is a word. `model`: only the model's own words, as if
 * the system dictionary knew nothing else, so a model that adds a word also stops it being
 * corrected. `shared`: every model reads the same dictionary (every word any model has), which
 * fixes which literals count as words; the models still score and offer different words.
 * Neither is UITextChecker.
 */
const runs = [['tap', 'typical', 'model'], ['tap', 'typical', 'shared'], ['tap', 'sloppy', 'model'], ['swipe', 'typical', 'model']] as const;
/** Evaluated sets, what their text is, and where it comes from. Touches are always synthetic. */
const sets = {
  english: 'real: OpenAssistant user turns, held-out conversations',
  'hinglish-dakshina': 'real: Dakshina romanized Hindi (Wikipedia sentences), test file',
  'marathi-dakshina': 'real: Dakshina romanized Marathi (Wikipedia sentences), test file',
  'hinglish-curated': 'authored: code-mixed chat written for this benchmark',
  'tech-curated': 'authored: developer chat written for this benchmark',
} as const;
const devSets = ['english-dev', 'hinglish-dev'];

const order = (s: Sentence) => createHash('sha256').update(s.id).digest('hex');
const sample = (xs: Sentence[], n: number) => [...xs].sort((a, b) => (order(a) < order(b) ? -1 : 1)).slice(0, n);

async function sentences() {
  const oasst = await oasstTurns();
  const dakshina = await dakshinaSentences();
  const marathi = await dakshinaSentences('mr');
  // The baseline is Hex's model, and the one the experiments were built on.
  await verifyStockProvenance();
  // Models built from another split, tokenisation or variant list would be scored on text they
  // trained on, or aren't the models these inputs make.
  const built = JSON.parse(readFileSync(join(out, 'build.json'), 'utf8'));
  const stale = built.splits?.oasst !== splitFingerprint(oasst) || built.splits?.dakshina !== splitFingerprint(dakshina) || built.splits?.marathi !== splitFingerprint(marathi)
    || built.splits?.variants !== variantsFingerprint(await dakshinaVariants())
    || artifacts.some((a) => built.artifacts?.[a] !== sha256File(join(out, a))) || built.stock !== sha256File(stockModel);
  if (stale) throw new Error('the built models are not from these splits, this stock model, or were changed: run build.ts again');
  return {
    english: sample(by(oasst, 'test'), 500),
    'hinglish-dakshina': sample(by(dakshina, 'test'), 500),
    'marathi-dakshina': sample(by(marathi, 'test'), 500),
    'hinglish-curated': curated('curated-hinglish'),
    'tech-curated': curated('curated-tech'),
    'english-dev': sample(by(oasst, 'dev'), 300),
    'hinglish-dev': sample(by(dakshina, 'dev'), 300),
  };
}

/** One line per clause: set, sentence and clause id, words. Clauses over 30 words are cut. */
function tsv(all: Record<string, Sentence[]>) {
  const lines: string[] = [];
  for (const [set, xs] of Object.entries(all)) {
    for (const s of xs) tokenize(s.text).forEach((c, i) => lines.push(`${set}\t${s.id}#${i}\t${c.slice(0, 30).join(' ')}`));
  }
  return lines.join('\n') + '\n';
}

type Tap = { set: string; id: string; pos: number; target: string; skip?: boolean; typed?: string; valid?: boolean; us?: number; literal?: number; replacement?: string; readings?: [string, number][] };
/** A swipe candidate: its text and cost, and for a contraction the LM cost the swiper gave it. */
type Candidate = [text: string, cost: number, lm?: number];
type Swipe = { set: string; id: string; pos: number; target: string; skip?: boolean; us?: number; candidates?: Candidate[] };
type Summary = { calls: number; p50us: number; p95us: number; p99us: number; loadus: number; modelBytes: number; words: number; pairs: number; rssBeforeKB: number; maxRSSKB: number };

function load<T>(path: string) {
  const records: T[] = [];
  let summary: Summary | undefined;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line);
    if (r.summary) { summary = r.summary; continue; }
    // Targets are lowercase; the decoders spell some words as typed ("I'm" for "i'm").
    const lower = <T extends [string, ...number[]]>(xs?: T[]) => xs?.map(([t, ...rest]) => [t.toLowerCase(), ...rest] as T);
    if (r.replacement) r.replacement = r.replacement.toLowerCase();
    r.readings = lower(r.readings);
    r.candidates = lower(r.candidates);
    records.push(r);
  }
  return { records, summary: summary! };
}

/** The pruned trigram: P(c | a b). */
function loadTrigram() {
  const tri = new Map<string, number>();
  for (const line of readFileSync(join(out, 'trigram.tsv'), 'utf8').split('\n')) {
    const [k, p] = line.split('\t');
    if (k) tri.set(k, Number(p));
  }
  return tri;
}

/** The two words before each record's word, from its clause. */
function contexts(tsvText: string) {
  const words = new Map<string, string[]>();
  for (const line of tsvText.split('\n')) {
    const [set, id, text] = line.split('\t');
    if (text !== undefined) words.set(`${set}\t${id}`, text.split(' '));
  }
  return (r: { set: string; id: string; pos: number }) => {
    const w = words.get(`${r.set}\t${r.id}`)!;
    return { words: w, prev: r.pos > 0 ? w[r.pos - 1] : undefined, prev2: r.pos > 1 ? w[r.pos - 2] : undefined };
  };
}

/** Features of one candidate for the rerankers (see rerank.ts). */
type Features = { lm: number; delta: number; hasTri: number; unigram: number };
/** `unknown`: the LM cost the decoder gave a word the model lacks (a valid literal's is 15);
 * `decoderLM`: the LM cost the decoder gave this very candidate, when it isn't the model's. */
function lmFeatures(m: Model, index: Map<string, number>, tri: Map<string, number>, mu: number, text: string, prev?: string, prev2?: string, unknown = 22, decoderLM?: number): Features {
  if (text.includes(' ')) return { lm: 22, delta: 0, hasTri: 0, unigram: 22 };
  const lm = decoderLM ?? lmCost(m, index, text, prev) ?? unknown;
  const unigram = lmCost(m, index, text) ?? unknown;
  const p3 = prev && prev2 ? tri.get(`${prev2} ${prev} ${text}`) : undefined;
  if (p3 === undefined) return { lm, delta: 0, hasTri: 0, unigram };
  return { lm, delta: -Math.log(mu * p3 + (1 - mu) * Math.exp(-lm)) - lm, hasTri: 1, unigram };
}

const tapMargin = (valid: boolean) => (valid ? 7 : 2);

/** The word a tap record ends as: the decoder's, or a reranker's reading of the same candidates. */
type TapPolicy = (r: Tap) => string;
const baselineTap: TapPolicy = (r) => r.replacement ?? r.typed!;

/** Tap scores over decided words: overall accuracy, preservation of correctly typed words,
 * recovery of mistyped ones, and the decoder's recall of a mistyped target among its literal,
 * replacement and three readings (what the strip can offer, whatever the policy puts in). */
function tapScores(records: Tap[], policy: TapPolicy) {
  let n = 0, correct = 0, clean = 0, kept = 0, mistyped = 0, recovered = 0, recalled = 0;
  for (const r of records) {
    if (r.skip || r.literal === undefined) continue;
    n++;
    const final = policy(r);
    if (final === r.target) correct++;
    if (r.typed === r.target) { clean++; if (final === r.target) kept++; } else {
      mistyped++;
      if (final === r.target) recovered++;
      if (baselineTap(r) === r.target || (r.readings ?? []).some(([t]) => t === r.target)) recalled++;
    }
  }
  const pct = (a: number, b: number) => (b ? (100 * a) / b : NaN);
  return { words: n, accuracy: pct(correct, n), mistyped: pct(mistyped, n), preservation: pct(kept, clean), falseCorrections: pct(clean - kept, clean), recovery: pct(recovered, mistyped), recall3: pct(recalled, mistyped) };
}

type SwipeOrder = (r: Swipe) => string[];
const baselineSwipe: SwipeOrder = (r) => (r.candidates ?? []).map(([t]) => t);
function swipeScores(records: Swipe[], order: SwipeOrder) {
  let n = 0, top1 = 0, top3 = 0, recall = 0;
  for (const r of records) {
    if (r.skip) continue;
    n++;
    const ranked = order(r);
    if (ranked[0] === r.target) top1++;
    if (ranked.slice(0, 3).includes(r.target)) top3++;
    if (ranked.includes(r.target)) recall++;
  }
  return { words: n, top1: (100 * top1) / n, top3: (100 * top3) / n, recall4: (100 * recall) / n };
}

/** A 95% paired bootstrap interval for (b - a) in percentage points of per-word success,
 * resampling sentences (1,000 draws, fixed seed). */
function pairedInterval(a: Map<string, [number, number]>, b: Map<string, [number, number]>) {
  const ids = [...a.keys()];
  if (ids.length !== b.size || ids.some((id) => b.get(id)?.[1] !== a.get(id)![1])) throw new Error('bootstrap: the two runs decided different words');
  const rand = mulberry32(12345);
  const deltas: number[] = [];
  for (let k = 0; k < 1000; k++) {
    let sa = 0, sb = 0, n = 0;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[Math.floor(rand() * ids.length)];
      sa += a.get(id)![0]; sb += b.get(id)![0]; n += a.get(id)![1];
    }
    deltas.push((100 * (sb - sa)) / n);
  }
  deltas.sort((x, y) => x - y);
  return [deltas[25], deltas[974]] as const;
}
/** Successes and words by sentence (clauses of one message are one sentence). */
function bySentence<T extends { set: string; id: string; skip?: boolean }>(records: T[], set: string, ok: (r: T) => boolean | undefined) {
  const m = new Map<string, [number, number]>();
  for (const r of records) {
    if (r.set !== set || r.skip) continue;
    const verdict = ok(r);
    if (verdict === undefined) continue;
    const key = r.id.split('#')[0];
    const v = m.get(key) ?? [0, 0];
    m.set(key, [v[0] + (verdict ? 1 : 0), v[1] + 1]);
  }
  return m;
}

/** How often, in percent, the word that follows is among the three `nextWords` would offer. */
function nextWordHits(m: Model, sentences: Sentence[]) {
  const index = wordIndex(m);
  const offered = new Map<number, string[]>();
  let n = 0, hits = 0;
  for (const s of sentences) for (const clause of tokenize(s.text)) for (let i = 1; i < clause.length; i++) {
    n++;
    const a = index.get(clause[i - 1]);
    if (a === undefined) continue;
    let best = offered.get(a);
    if (!best) {
      const rank = (k: number) => m.pairCosts[k] * 256 + m.unigram[m.pairWords[k]];
      best = Array.from({ length: m.rows[a + 1] - m.rows[a] }, (_, k) => m.rows[a] + k).sort((x, y) => rank(x) - rank(y) || x - y).slice(0, 3).map((k) => m.words[m.pairWords[k]]);
      offered.set(a, best);
    }
    if (best.includes(clause[i])) hits++;
  }
  return (100 * hits) / n;
}

async function main() {
  for (const path of Object.values(models)) if (!existsSync(path)) throw new Error(`${path} is missing: run build.ts first`);
  const all = await sentences();
  const text = tsv(all);
  const tsvPath = join(out, 'sentences.tsv');
  writeFileSync(tsvPath, text);
  const context = contexts(text);
  const binary = buildHarness();
  Bun.gc(true);
  const heapBefore = process.memoryUsage().heapUsed;
  const tri = loadTrigram();
  Bun.gc(true);
  const trigramHeapMB = (process.memoryUsage().heapUsed - heapBefore) / 1e6;
  const report: string[] = [];
  const json: Record<string, unknown> = {};

  // Real text, no touches: how well each model predicts held-out words.
  report.push('## Held-out text, no touches: mean decoder LM cost and out-of-vocabulary rate\n');
  report.push('Mean -ln P(word | word before) as the decoder reads it (quantised, backed off, not normalised; a word the model lacks costs 22). Lower predicts better.\n');
  report.push('| Set | Text | ' + Object.keys(models).map((m) => `${m} nats/word (OOV %)`).join(' | ') + ' |');
  report.push('| --- | --- |' + Object.keys(models).map(() => ' --- |').join(''));
  const parsed = Object.fromEntries(Object.entries(models).map(([name, path]) => [name, read(new Uint8Array(readFileSync(path)))])) as Record<ModelName, Model>;
  for (const set of Object.keys(sets) as (keyof typeof sets)[]) {
    const cells = (Object.keys(models) as ModelName[]).map((name) => {
      const m = parsed[name], index = wordIndex(m);
      const words = all[set].flatMap((s) => tokenize(s.text).flat());
      const oov = words.filter((w) => !index.has(w)).length / words.length;
      return `${meanCost(m, all[set], index).toFixed(2)} (${(100 * oov).toFixed(1)})`;
    });
    report.push(`| ${set} | ${sets[set]} | ${cells.join(' | ')} |`);
  }

  report.push('\n## Held-out text, no touches: next word among the three the model suggests\n');
  report.push('As `TypingDecoderModel.nextWords`: the three likeliest words after the one before, offered before any touch. Over words with a word before them.\n');
  report.push('| Set | ' + Object.keys(models).map((m) => `${m} %`).join(' | ') + ' |\n| --- |' + Object.keys(models).map(() => ' --- |').join(''));
  for (const set of Object.keys(sets) as (keyof typeof sets)[]) {
    report.push(`| ${set} | ${(Object.keys(models) as ModelName[]).map((name) => nextWordHits(parsed[name], all[set]).toFixed(1)).join(' | ')} |`);
  }

  // The shared dictionary: every word any model has.
  const dictionaryPath = join(out, 'dictionary.txt');
  writeFileSync(dictionaryPath, [...new Set(Object.values(parsed).flatMap((m) => m.words))].join('\n') + '\n');
  const multilingual = loadModel('multilingual'), reranker = loadReranker();
  const rerankTap = tapReranker(multilingual.read, reranker.tap, reranker.threshold), rerankSwipe = swipeReranker(multilingual.read, reranker.swipe);
  // Rerankers' inference cost in this process (Bun, not the keyboard): ns per decision and the
  // trigram's heap once loaded.
  const rerankCost: string[] = [];
  const nanos = (xs: number[]) => { xs.sort((a, b) => a - b); const q = (p: number) => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] / 1000; return `${q(0.5).toFixed(1)} / ${q(0.95).toFixed(1)}`; };

  for (const [mode, noise, validity] of runs) {
    report.push(`\n## Synthetic ${mode}s, ${noise} noise${mode === 'tap' ? `, ${validity === 'shared' ? 'shared dictionary' : "model's own words valid"}` : ''} (held-out text, generated touches)\n`);
    report.push('The word before is always the intended one (oracle context), even after the decoder got it wrong.\n');
    const results: Record<string, { records: (Tap | Swipe)[]; summary: Summary; passes: Summary[] }> = {};
    // Each model runs twice, the second pass in reverse order; decisions are identical, and the
    // table reports both passes' timings, since a background process slows one pass.
    const names = Object.keys(models) as ModelName[];
    for (const [pass, list] of [[1, names], [2, [...names].reverse()]] as const) {
      for (const name of list) {
        const jsonl = join(out, `${name}.${mode}.${noise}.${validity}.${pass}.jsonl`);
        // Fixed hash seed: the decoder breaks cost ties in dictionary order, which Swift
        // otherwise randomises per process (on a phone too), so two runs would disagree.
        const run = Bun.spawnSync([binary, models[name], tsvPath, mode, noise, jsonl, ...(validity === 'shared' ? [dictionaryPath] : [])], { stderr: 'inherit', env: { ...process.env, SWIFT_DETERMINISTIC_HASHING: '1' } });
        if (!run.success) throw new Error(`bench failed for ${name} ${mode} ${noise} ${validity}`);
        const result = load<Tap | Swipe>(jsonl);
        if (!results[name]) { results[name] = { ...result, passes: [result.summary] }; continue; }
        results[name].passes.push(result.summary);
        const decisions = (xs: (Tap | Swipe)[]) => xs.map((r) => JSON.stringify({ ...r, us: undefined }));
        const [a, b] = [decisions(results[name].records), decisions(result.records)];
        if (a.length !== b.length || a.some((x, i) => x !== b[i])) throw new Error(`${name} ${mode} ${noise} ${validity}: the two passes decided differently`);
      }
    }
    const rows: string[] = [];
    const stockRecords = results.stock.records;
    // Every model reads the same words in the same order, so records pair one to one.
    const key = (r: Tap | Swipe) => `${r.set}\t${r.id}\t${r.pos}\t${r.target}`;
    for (const { records } of Object.values(results)) {
      if (records.length !== stockRecords.length || records.some((r, i) => key(r) !== key(stockRecords[i]))) throw new Error('models read different words');
    }
    for (const [name, { records, passes }] of Object.entries(results)) {
      const m = parsed[name as ModelName], index = wordIndex(m);
      const policies: [string, TapPolicy | SwipeOrder][] = [['decoder', mode === 'tap' ? baselineTap : baselineSwipe]];
      // Reference: what you typed, never corrected (Settings' autocorrect off).
      if (mode === 'tap' && name === 'stock') policies.push(['autocorrect off', (r: Tap) => r.typed!]);
      // The multilingual model has its own reranker, trained beforehand.
      const own = name === 'multilingual';
      if (own) {
        policies.push([`neural reranker (${mode === 'tap' ? `${reranker.tap.weights.length} parameters, threshold ${reranker.threshold}` : `${reranker.swipe.weights.length} parameters`})`, mode === 'tap'
          ? (r: Tap) => { const w = wordOf(r as Raw, context(r).words); return w ? rerankTap(w) : baselineTap(r); }
          : (r: Swipe) => { const w = wordOf(r as Raw, context(r).words); return w ? rerankSwipe(w) : []; }]);
      }
      // Baseline rerankers, fitted on the dev sets of this very run, then scored on the eval sets.
      const instances = (r: Tap | Swipe, mu: number): Instance | undefined => {
        const { prev, prev2 } = context(r);
        const lmWeight = mode === 'tap' ? 1.5 : 1;
        const raw: [string, number, boolean, number?][] = mode === 'tap'
          ? (() => { const t = r as Tap; return t.literal === undefined ? [] : [[t.typed!, t.literal, true] as [string, number, boolean], ...(t.readings ?? []).map(([x, c]) => [x, c, false] as [string, number, boolean])]; })()
          : ((r as Swipe).candidates ?? []).map(([x, c, lm]) => [x, c, false, lm] as [string, number, boolean, number?]);
        if (!raw.length) return undefined;
        const min = Math.min(...raw.map(([, c]) => c));
        return {
          target: raw.findIndex(([x]) => x === r.target),
          valid: mode === 'tap' ? Boolean((r as Tap).valid) : false,
          candidates: raw.map(([x, c, literal, decoderLM], rank) => {
            const f = lmFeatures(m, index, tri, mu, x, prev, prev2, literal && (r as Tap).valid ? 15 : 22, decoderLM);
            return { text: x, cost: c, literal, trigramCost: c + lmWeight * f.delta, features: [(c - min) / 10, literal ? 1 : 0, literal && (r as Tap).valid ? 1 : 0, f.lm / 10, f.delta, f.hasTri, f.unigram / 10, x.length / 10, x.includes(' ') ? 1 : 0, rank / 4] };
          }),
        };
      };
      if (!own) {
        const dev = records.filter((r) => devSets.includes(r.set));
        // Trigram: the interpolation weight with the best dev accuracy (or top-1).
        const devScore = (p: TapPolicy | SwipeOrder) => mode === 'tap' ? tapScores(dev as Tap[], p as TapPolicy).accuracy : swipeScores(dev as Swipe[], p as SwipeOrder).top1;
        const trigramPolicy = (mu: number): TapPolicy | SwipeOrder => mode === 'tap'
          ? (r: Tap) => {
            const inst = instances(r, mu);
            if (!inst) return baselineTap(r);
            const literal = inst.candidates[0];
            const best = inst.candidates.slice(1).sort((a, b) => a.trigramCost - b.trigramCost)[0];
            if (best && literal.trigramCost - best.trigramCost >= tapMargin(inst.valid)) return best.text;
            return r.typed!;
          }
          : (r: Swipe) => instances(r, mu)?.candidates.sort((a, b) => a.trigramCost - b.trigramCost).map((c) => c.text) ?? [];
        const mus = [0.3, 0.5, 0.7, 0.9];
        const mu = mus.reduce((a, b) => (devScore(trigramPolicy(b)) > devScore(trigramPolicy(a)) ? b : a));
        // Control: the trigram's decision rule with no trigram (μ 0 leaves every cost as it is). The
        // rule alone keeps some literals the decoder replaced, such as its missed-space reading.
        if (mode === 'tap') policies.push(['trigram rule, no trigram (μ 0)', trigramPolicy(0)]);
        policies.push([`trigram (μ ${mu})`, trigramPolicy(mu)]);
        // The small MLP over the same candidates. Taps replace the literal when the best reading
        // beats it by a threshold, one for a valid literal and one for any other (as the decoder's
        // two margins), chosen on dev: the best mean accuracy of the two dev sets whose false
        // corrections each stay at or below the decoder's on that set.
        const devInstances = dev.map((r) => instances(r, mu)).filter((i): i is Instance => !!i && i.target >= 0);
        const net = fit(devInstances, 1);
        /** The best reading and how far the MLP puts it above the literal. */
        const lead = (r: Tap) => {
          const inst = instances(r, mu);
          if (!inst) return undefined;
          const s = score(net, inst);
          let best = 1;
          for (let i = 2; i < s.length; i++) if (s[i] > s[best]) best = i;
          return best < s.length ? { text: inst.candidates[best].text, by: s[best] - s[0], valid: inst.valid } : { text: '', by: -Infinity, valid: inst.valid };
        };
        const mlpTap = (lookup: (r: Tap) => ReturnType<typeof lead>, valid: number, invalid: number): TapPolicy => (r) => {
          const l = lookup(r);
          if (!l) return baselineTap(r);
          return l.by > (l.valid ? valid : invalid) ? l.text : r.typed!;
        };
        const mlpSwipe: SwipeOrder = (r: Swipe) => { const inst = instances(r, mu); if (!inst) return []; const s = score(net, inst); return inst.candidates.map((c, i) => [c.text, s[i]] as const).sort((a, b) => b[1] - a[1]).map(([t]) => t); };
        let thresholds = [0, 0];
        if (mode === 'tap') {
          const leads = new Map((dev as Tap[]).map((r) => [r, lead(r)]));
          const perSet = devSets.map((set) => dev.filter((r) => r.set === set) as Tap[]);
          const allowed = perSet.map((d) => tapScores(d, baselineTap).falseCorrections);
          let bestAccuracy = -1;
          for (let v = -2; v <= 8; v += 0.5) for (let u = -2; u <= 8; u += 0.5) {
            const s = perSet.map((d) => tapScores(d, mlpTap((r) => leads.get(r), v, u)));
            const accuracy = s.reduce((n, x) => n + x.accuracy, 0) / s.length;
            if (s.every((x, i) => x.falseCorrections <= allowed[i]) && accuracy > bestAccuracy) { bestAccuracy = accuracy; thresholds = [v, u]; }
          }
        }
        const mlpPolicy = mode === 'tap' ? mlpTap(lead, thresholds[0], thresholds[1]) : mlpSwipe;
        policies.push([mode === 'tap' ? `MLP (${net.parameters} parameters, thresholds ${thresholds[0]} valid / ${thresholds[1]} other)` : `MLP (${net.parameters} parameters)`, mlpPolicy]);
        json[`${name}.${mode}.${noise}.${validity}`] = { passes, trigramMu: mu, mlpThresholds: thresholds };
      }

      // Inference cost of each reranker over the eval sets, features and scoring included.
      if ((name === 'stock' || own) && validity === 'model' && noise === 'typical') {
        const evalRecords = records.filter((r) => !devSets.includes(r.set) && !r.skip);
        for (const [label, policy] of policies.slice(own ? -1 : -2)) {
          const times: number[] = [];
          for (const r of evalRecords) { const t = Bun.nanoseconds(); (policy as (x: Tap | Swipe) => unknown)(r); times.push(Bun.nanoseconds() - t); }
          rerankCost.push(`| ${mode} | ${name} | ${label} | ${times.length} | ${nanos(times)} |`);
        }
      }

      for (const [policyName, policy] of policies) {
        for (const set of Object.keys(sets)) {
          const subset = records.filter((r) => r.set === set);
          if (mode === 'tap') {
            const s = tapScores(subset as Tap[], policy as TapPolicy);
            const [lo, hi] = pairedInterval(
              bySentence(stockRecords as Tap[], set, (r) => (r.literal === undefined ? undefined : baselineTap(r) === r.target)),
              bySentence(subset as Tap[], set, (r) => (r.literal === undefined ? undefined : (policy as TapPolicy)(r) === r.target)),
            );
            const recall = policyName === 'decoder' ? s.recall3.toFixed(1) : '—';
            rows.push(`| ${set} | ${name} | ${policyName} | ${s.words} | ${s.accuracy.toFixed(2)} | ${lo.toFixed(2)} to ${hi.toFixed(2)} | ${s.mistyped.toFixed(1)} | ${s.recovery.toFixed(1)} | ${recall} | ${s.falseCorrections.toFixed(2)} | ${s.preservation.toFixed(2)} |`);
          } else {
            const s = swipeScores(subset as Swipe[], policy as SwipeOrder);
            const [lo, hi] = pairedInterval(
              bySentence(stockRecords as Swipe[], set, (r) => baselineSwipe(r)[0] === r.target),
              bySentence(subset as Swipe[], set, (r) => (policy as SwipeOrder)(r)[0] === r.target),
            );
            rows.push(`| ${set} | ${name} | ${policyName} | ${s.words} | ${s.top1.toFixed(2)} | ${lo.toFixed(2)} to ${hi.toFixed(2)} | ${s.top3.toFixed(2)} | ${s.recall4.toFixed(2)} |`);
          }
        }
      }
    }
    report.push(mode === 'tap'
      ? '| Set | Model | Reader | Words | Accuracy % | Δ vs stock decoder (95% CI, pp) | Mistyped % | Recovery % | Decoder recall@3 % | False corrections % | Preservation % |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
      : '| Set | Model | Reader | Words | Top-1 % | Δ vs stock decoder (95% CI, pp) | Top-3 % | Recall@4 % |\n| --- | --- | --- | --- | --- | --- | --- | --- |');
    report.push(...rows.sort());
    report.push('\n| Model | Pass | Calls | p50 µs | p95 µs | p99 µs | Load µs | Peak RSS MB (before load) | Model MB |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const [name, { passes }] of Object.entries(results)) passes.forEach((s, i) => {
      report.push(`| ${name} | ${i + 1} | ${s.calls} | ${s.p50us.toFixed(0)} | ${s.p95us.toFixed(0)} | ${s.p99us.toFixed(0)} | ${s.loadus.toFixed(0)} | ${(s.maxRSSKB / 1024).toFixed(1)} (${(s.rssBeforeKB / 1024).toFixed(1)}) | ${(s.modelBytes / 1e6).toFixed(3)} |`);
    });
  }
  report.push('\n## Rerankers: inference cost on top of the decoder (typical noise)\n');
  report.push(`Measured in Bun on the bench machine, per decision, features and scoring included; the keyboard would run them in Swift. The trigram has ${tri.size} entries (${(Bun.file(join(out, 'trigram.tsv')).size / 1e6).toFixed(3)} MB as TSV, ${trigramHeapMB.toFixed(1)} MB of heap once loaded here; about ${(tri.size * 13 / 1e6).toFixed(3)} MB if packed at 13 bytes an entry). The baseline MLP has 97 parameters.\n`);
  report.push('| Mode | Model | Reranker | Decisions | p50 / p95 µs |\n| --- | --- | --- | --- | --- |');
  report.push(...rerankCost);
  writeFileSync(join(out, 'report.md'), report.join('\n') + '\n');
  writeFileSync(join(out, 'report.json'), JSON.stringify(json, null, 2));
  console.log(report.join('\n'));
}

if (import.meta.main) await main();
