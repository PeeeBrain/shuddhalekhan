// Trains the neural reranker for the multilingual model: one net for taps, whatever their noise,
// and one for swipes. Each fold of the train sentences is typed with synthetic touches and read by
// the model built without it, so the net learns from decisions like the ones it will see. Picks the
// tap threshold on validation sentences and writes <cache>/out/reranker.json. The test sets are not read.
//
//     bun mobile/keyboard-bench/build.ts && bun mobile/keyboard-bench/train.ts
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { artifacts, by, out, sha256File } from './build';
import { dakshinaSentences, folds, here, oasstTurns, tokenize, type Sentence } from './data';
import { read } from './hxtm';
import { fit, pack, reader, swipeReranker, tapReranker, training, type Candidate, type Net, type Word } from './rerank';

/** One word as the harness read it, with what the reranker needs of it. */
export type Decision = { set: string; target: string; decided: string; word: Word };
/** A harness record: `readings` for a tap, `candidates` for a swipe. */
export type Raw = { set: string; id: string; pos: number; target: string; skip?: boolean; typed?: string; valid?: boolean; literal?: number; replacement?: string; readings?: [string, number][]; candidates?: Candidate[] };

/** The reranker's view of a record: a tap's literal and then the decoder's readings, or a swipe's
 * candidates; undefined for a word the decoder doesn't decide. Targets are lowercase. */
export function wordOf(r: Raw, words: string[]): Word | undefined {
  if (r.skip) return undefined;
  if (r.candidates) return { candidates: r.candidates.map(([t, c, lm]) => [t.toLowerCase(), c, lm]), words, pos: r.pos };
  if (r.literal === undefined) return undefined;
  return { candidates: [[r.typed!, r.literal], ...(r.readings ?? []).map(([t, c]) => [t.toLowerCase(), c] as Candidate)], typed: r.typed!, valid: r.valid, words, pos: r.pos };
}

/** The Swift harness, rebuilt only when it or the keyboard's own sources changed since. */
export function buildHarness() {
  const binary = join(out, 'swift', 'bench');
  if (existsSync(binary)) {
    const changed = Bun.spawnSync(['find', join(here, 'swift'), join(here, '..', 'targets', 'transcript-keyboard', 'Typing'), '-type', 'f', '-newer', binary]);
    if (changed.success && !changed.stdout.length) return binary;
  }
  const build = Bun.spawnSync(['bash', join(here, 'swift', 'build.sh'), join(out, 'swift')], { stderr: 'inherit' });
  if (!build.success) throw new Error('swift build failed');
  return build.stdout.toString().trim();
}

const lines = (set: string, xs: Sentence[]) => xs.flatMap((s) => tokenize(s.text).map((c, i) => `${set}\t${s.id}#${i}\t${c.slice(0, 30).join(' ')}`));

type Job = { model: string; lines: string[]; mode: 'tap' | 'swipe'; noise: string; dictionary?: string };
/** Runs the harness over `job` in chunks, a chunk at most once for the same inputs. */
function decoder(binary: string) {
  const cached = join(out, 'decisions');
  mkdirSync(cached, { recursive: true });
  const harness = sha256File(binary);
  // Chunks in flight across every job: half the cores, so the machine stays usable.
  const free = Array.from({ length: Math.max(1, availableParallelism() >> 1) }, () => Promise.resolve());
  let turn = 0;
  return async (job: Job): Promise<Decision[]> => {
    const size = job.mode === 'swipe' ? 400 : 2000, paths: Promise<[string, string[]]>[] = [];
    const model = sha256File(job.model), dictionary = job.dictionary ? sha256File(job.dictionary) : '';
    for (let from = 0; from < job.lines.length; from += size) {
      const chunk = job.lines.slice(from, from + size), text = chunk.join('\n') + '\n';
      const key = createHash('sha256').update([harness, model, dictionary, job.mode, job.noise, text].join('\0')).digest('hex').slice(0, 32);
      const path = join(cached, `${key}.jsonl`), slot = turn++ % free.length;
      const run = free[slot].then(async () => {
        if (existsSync(path)) return;
        writeFileSync(`${path}.tsv`, text);
        const child = Bun.spawn([binary, job.model, `${path}.tsv`, job.mode, job.noise, `${path}.part`, ...(job.dictionary ? [job.dictionary] : [])], { stderr: 'inherit', env: { ...process.env, SWIFT_DETERMINISTIC_HASHING: '1' } });
        if (await child.exited) throw new Error(`harness failed on ${path}`);
        renameSync(`${path}.part`, path);
      });
      free[slot] = run;
      paths.push(run.then(() => [path, chunk]));
    }
    const decisions: Decision[] = [];
    for (const [path, chunk] of await Promise.all(paths)) {
      const words = new Map(chunk.map((l) => { const [set, id, text] = l.split('\t'); return [`${set}\t${id}`, text.split(' ')]; }));
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        if (!line || line.startsWith('{"summary"')) continue;
        const r = JSON.parse(line) as Raw, word = wordOf(r, words.get(`${r.set}\t${r.id}`)!);
        if (word) decisions.push({ set: r.set, target: r.target, decided: r.typed === undefined ? word.candidates[0]?.[0] : (r.replacement?.toLowerCase() ?? r.typed), word });
      }
    }
    return decisions;
  };
}

/** Words right, and words typed right that were changed, in percent. */
export function tapScore(decisions: Decision[], final: (d: Decision) => string) {
  let right = 0, clean = 0, changed = 0;
  for (const d of decisions) {
    const text = final(d);
    if (text === d.target) right++;
    if (d.word.typed === d.target) { clean++; if (text !== d.target) changed++; }
  }
  return { accuracy: (100 * right) / decisions.length, wronglyChanged: (100 * changed) / clean };
}
const swipeScore = (decisions: Decision[], first: (d: Decision) => string | undefined) => (100 * decisions.filter((d) => first(d) === d.target).length) / decisions.length;

/** Validation words typed right that a reranked tap may change, in percent of each set at each noise.
 * English is held well under its goal of 0.288, since a set this size is a few dozen changes. */
const mostChanged: Record<string, number> = { english: 0.15, hi: 1, mr: 1 };

export type Reranker = { threshold: number; tap: Net; swipe: Net };
export function loadReranker(): Reranker {
  const saved = JSON.parse(readFileSync(join(out, 'reranker.json'), 'utf8'));
  if (saved.artifacts !== artifactsHash()) throw new Error('reranker.json was trained on other models: run train.ts again');
  const net = (n: { hidden: number; weights: number[] }): Net => ({ hidden: n.hidden, weights: Float32Array.from(n.weights) });
  return { threshold: saved.threshold, tap: net(saved.tap), swipe: net(saved.swipe) };
}
const artifactsHash = () => createHash('sha256').update(artifacts.map((a) => sha256File(join(out, a))).join()).digest('hex');

export const loadModel = (name: string) => {
  const model = read(new Uint8Array(readFileSync(join(out, `${name}.typingmodel`))));
  return { model, read: reader(model, new Int8Array(readFileSync(join(out, `${name}.languages`)))) };
};

/** The decisions to train and tune on. Taps are typed four times over, at both noises, half of
 * them with stock's words also counting as valid, as a phone's dictionary knows more than the model. */
export async function decisions(mode: 'tap' | 'swipe') {
  const texts = { english: await oasstTurns(), hi: await dakshinaSentences('hi'), mr: await dakshinaSentences('mr') };
  const decode = decoder(buildHarness());
  const dictionary = join(out, 'train-dictionary.txt');
  writeFileSync(dictionary, [...new Set([...read(new Uint8Array(readFileSync(join(out, 'conversational-hinglish.typingmodel')))).words, ...loadModel('multilingual').model.words])].join('\n') + '\n');
  const noises = mode === 'tap' ? ['typical', 'sloppy'] : ['typical'];
  const passes = mode === 'tap' ? 4 : 1;
  const train = Array.from({ length: folds }, (_, k) => ({ fold: k, sets: noises.flatMap((noise) => Array.from({ length: passes }, (_, pass) => decode({
    model: join(out, `fold-${k}.typingmodel`), mode, noise, dictionary: pass % 2 ? dictionary : undefined,
    lines: Object.entries(texts).flatMap(([set, xs]) => lines(`${set}-train-${pass}`, by(xs, 'train').filter((s) => s.fold === k))),
  }))) }));
  const dev = noises.flatMap((noise) => Object.entries(texts).map(([set, xs]) => ({ set, noise, decisions: decode({ model: join(out, 'multilingual.typingmodel'), mode, noise, lines: lines(`${set}-dev`, by(xs, 'dev')) }) })));
  const packed = [];
  for (const { fold, sets } of train) {
    const { read } = loadModel(`fold-${fold}`);
    for (const set of sets) packed.push(pack(read, (await set).map(({ word, target }) => ({ word, target: word.candidates.findIndex(([t]) => t === target) }))));
  }
  return { train: packed, dev: await Promise.all(dev.map(async (d) => ({ ...d, decisions: await d.decisions }))) };
}

async function main() {
  const { read } = loadModel('multilingual');
  const report: Record<string, unknown> = {};
  const taps = await decisions('tap');
  const tap = fit(taps.train);
  let threshold = 0;
  const within = (t: number) => taps.dev.every(({ set, decisions }) => tapScore(decisions, (d) => tapReranker(read, tap, t)(d.word)).wronglyChanged <= mostChanged[set]);
  while (threshold < 6 && !within(threshold)) threshold += 0.25;
  const rerank = tapReranker(read, tap, threshold);
  for (const { set, noise, decisions } of taps.dev) report[`${set} taps, ${noise}`] = { decoder: tapScore(decisions, (d) => d.decided), reranked: tapScore(decisions, (d) => rerank(d.word)) };
  const swipes = await decisions('swipe');
  const swipe = fit(swipes.train);
  const order = swipeReranker(read, swipe);
  for (const { set, decisions } of swipes.dev) report[`${set} swipes`] = { decoder: swipeScore(decisions, (d) => d.decided), reranked: swipeScore(decisions, (d) => order(d.word)[0]) };
  const plain = (n: Net) => ({ hidden: n.hidden, weights: [...n.weights] });
  writeFileSync(join(out, 'reranker.json'), JSON.stringify({ artifacts: artifactsHash(), training, threshold, dev: report, tap: plain(tap), swipe: plain(swipe) }));
  console.log(JSON.stringify({ threshold, trainedOn: { taps: taps.train.reduce((n, s) => n + s.targets.length, 0), swipes: swipes.train.reduce((n, s) => n + s.targets.length, 0) }, dev: report }, null, 1));
}

if (import.meta.main) await main();
